import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  increment,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { getSeededCommunityCounts } from '../communityCounts';
import {
  asActionError,
  createNotification,
  pushAdminFeed,
  requireAuthUser,
  sanitizeId,
  sanitizeText,
} from './common';

export async function requestCommunityJoin(params: {
  communityId: string;
  communityName: string;
}): Promise<{ status: 'pending' | 'approved' | 'muted' }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const communityName = sanitizeText(params.communityName, 80, communityId);
    const userRef = doc(db, 'users', user.uid);
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) throw new Error('Profile not found. Please refresh and try again.');
    const userData = userSnap.data();
    if (userData.banned || userData.frozen) {
      throw new Error('Your account is currently restricted from joining communities.');
    }

    const userMemRef = doc(db, 'users', user.uid, 'memberships', communityId);
    const roomRef = doc(db, 'communities_state', communityId);
    const roomMemRef = doc(db, 'communities_state', communityId, 'members', user.uid);
    const username = String(userData.username || 'trader');

    let alreadyActiveStatus: 'approved' | 'muted' | null = null;

    await runTransaction(db, async (tx) => {
      const [roomMemSnap, userMemSnap] = await Promise.all([
        tx.get(roomMemRef),
        tx.get(userMemRef),
      ]);

      const currentStatus = String(
        roomMemSnap.data()?.status || userMemSnap.data()?.status || ''
      );

      if (currentStatus === 'approved' || currentStatus === 'muted') {
        alreadyActiveStatus = currentStatus;
        return;
      }
      if (currentStatus === 'pending') {
        throw new Error('Your join request is already pending approval.');
      }
      if (currentStatus === 'kicked') {
        throw new Error('You were removed from this community by an administrator.');
      }

      tx.set(userMemRef, {
        communityId,
        status: 'pending',
        role: 'member',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(roomMemRef, {
        uid: user.uid,
        username,
        avatar: userData.avatar || '',
        status: 'pending',
        role: 'member',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    });

    if (alreadyActiveStatus) {
      return { status: alreadyActiveStatus };
    }

    // Best-effort pending counter sync outside the core transaction so legacy rules never block join requests
    try {
      const roomSnap = await getDoc(roomRef);
      if (roomSnap.exists()) {
        await updateDoc(roomRef, {
          pendingJoinCount: increment(1),
          updatedAt: serverTimestamp(),
        });
      } else {
        const seed = getSeededCommunityCounts(communityId);
        await setDoc(roomRef, {
          id: communityId,
          name: communityName,
          locked: false,
          memberBase: seed.memberBase,
          onlineBase: seed.onlineBase,
          botCount: 25,
          activityLevel: 'medium',
          rules: 'Respect fellow traders. No spam, phishing links, or unsolicited DMs.',
          pinnedMessage: null,
          pendingJoinCount: 1,
          leaseHolder: '',
          leaseUntil: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Non-fatal: admin feeds and member listeners still surface pending requests
    }

    await Promise.allSettled([
      createNotification({
        uid: user.uid,
        title: 'Join Request Submitted',
        message: `Your request to join ${communityName} is pending admin approval.`,
        type: 'community_pending',
        communityId,
        link: '/communities',
      }),
      pushAdminFeed({
        category: 'community',
        actorUid: user.uid,
        actorUsername: username,
        summary: `@${username} requested to join ${communityName}`,
      }),
    ]);

    return { status: 'pending' };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function createTicket(params: {
  subject: string;
  text: string;
}): Promise<{ ticketId: string }> {
  try {
    const user = requireAuthUser();
    const subject = sanitizeText(params.subject, 120);
    const text = sanitizeText(params.text, 1000);
    if (subject.length < 3 || text.length < 2) {
      throw new Error('Please enter a subject and message.');
    }

    const userSnap = await getDoc(doc(db, 'users', user.uid));
    const username = String(userSnap.data()?.username || 'Trader');

    const ticketRef = doc(collection(db, 'support_tickets'));
    const batch = writeBatch(db);
    batch.set(ticketRef, {
      uid: user.uid,
      username,
      subject,
      status: 'open',
      lastMessage: text.slice(0, 140),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.set(doc(collection(db, 'support_tickets', ticketRef.id, 'messages')), {
      authorId: user.uid,
      authorUsername: username,
      isAdmin: false,
      text,
      createdAt: serverTimestamp(),
    });
    await batch.commit();

    await pushAdminFeed({
      category: 'support',
      actorUid: user.uid,
      actorUsername: username,
      summary: `@${username} opened support ticket: "${subject}"`,
    });

    return { ticketId: ticketRef.id };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function replyTicket(params: {
  ticketId: string;
  text: string;
  isAdmin?: boolean;
}): Promise<void> {
  try {
    const user = requireAuthUser();
    const ticketId = sanitizeId(params.ticketId, 'ticket');
    const text = sanitizeText(params.text, 1000);
    if (!text) throw new Error('Message cannot be empty.');

    const ticketRef = doc(db, 'support_tickets', ticketId);
    const [ticketSnap, userSnap] = await Promise.all([
      getDoc(ticketRef),
      getDoc(doc(db, 'users', user.uid)),
    ]);
    if (!ticketSnap.exists()) throw new Error('Support ticket not found.');
    const ticket = ticketSnap.data();
    const username = String(userSnap.data()?.username || 'Trader');
    const isAdmin = Boolean(params.isAdmin);

    const batch = writeBatch(db);
    batch.set(doc(collection(db, 'support_tickets', ticketId, 'messages')), {
      authorId: user.uid,
      authorUsername: username,
      isAdmin,
      text,
      createdAt: serverTimestamp(),
    });
    batch.update(ticketRef, {
      status: isAdmin ? 'answered' : 'open',
      lastMessage: text.slice(0, 140),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();

    if (isAdmin && ticket.uid !== user.uid) {
      await createNotification({
        uid: String(ticket.uid),
        title: 'Support Reply Received',
        message: `Support replied to "${String(ticket.subject)}": ${text.slice(0, 120)}`,
        type: 'support_reply',
        link: '/support',
      });
    } else {
      await pushAdminFeed({
        category: 'support',
        actorUid: user.uid,
        actorUsername: username,
        summary: `@${username} replied on ticket "${String(ticket.subject)}"`,
      });
    }
  } catch (err) {
    throw asActionError(err);
  }
}

export async function closeTicket(ticketIdRaw: string): Promise<void> {
  try {
    requireAuthUser();
    const ticketId = sanitizeId(ticketIdRaw, 'ticket');
    await updateDoc(doc(db, 'support_tickets', ticketId), {
      status: 'closed',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    throw asActionError(err);
  }
}

export async function deleteAdminDoc(collectionName: string, id: string): Promise<void> {
  try {
    requireAuthUser();
    await deleteDoc(doc(db, collectionName, id));
  } catch (err) {
    throw asActionError(err);
  }
}
