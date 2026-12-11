import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { getSeededCommunityCounts } from '../communityCounts';
import { BOT_PERSONAS } from '../botContent';
import {
  asActionError,
  createNotification,
  pushAdminFeed,
  pushAuditLog,
  requireAuthUser,
  sanitizeId,
  sanitizeText,
} from './common';

export async function submitKyc(params: {
  fullName: string;
  country: string;
  idType: string;
  idNumber: string;
  communityId: string;
  communityName: string;
  idPhotoData: string;
  selfiePhotoData: string;
}): Promise<{ kycId: string }> {
  try {
    const user = requireAuthUser();
    const fullName = sanitizeText(params.fullName, 100);
    const country = sanitizeText(params.country, 80);
    const idType = sanitizeText(params.idType, 40);
    const idNumber = sanitizeText(params.idNumber, 64);
    const communityId = sanitizeId(params.communityId || 'btc-alpha-desk', 'community');
    const communityName = sanitizeText(params.communityName, 80, 'Trading Community');
    const idPhotoData = typeof params.idPhotoData === 'string' ? params.idPhotoData : '';
    const selfiePhotoData = typeof params.selfiePhotoData === 'string' ? params.selfiePhotoData : '';

    if (fullName.length < 2 || country.length < 2 || idNumber.length < 4) {
      throw new Error('Please complete all required identity fields.');
    }
    if (!idPhotoData.startsWith('data:image/') || !selfiePhotoData.startsWith('data:image/')) {
      throw new Error('Please upload valid ID and selfie photos.');
    }
    if (idPhotoData.length > 360000 || selfiePhotoData.length > 360000) {
      throw new Error('Uploaded images are too large. Please retry with smaller photos.');
    }

    const userRef = doc(db, 'users', user.uid);
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) throw new Error('User profile not found.');
    const userData = userSnap.data();

    const kycRef = doc(collection(db, 'kyc_requests'));
    const userMemRef = doc(db, 'users', user.uid, 'memberships', communityId);
    const roomMemRef = doc(db, 'communities_state', communityId, 'members', user.uid);

    await runTransaction(db, async (tx) => {
      const roomMemSnap = await tx.get(roomMemRef);
      const currentStatus = roomMemSnap.exists() ? String(roomMemSnap.data().status || '') : '';
      const skipMemUpdate = currentStatus === 'approved' || currentStatus === 'kicked';

      tx.set(kycRef, {
        uid: user.uid,
        username: userData.username,
        email: (user.email || '').toLowerCase(),
        fullName,
        country,
        idType,
        idNumber,
        idPhotoData,
        selfiePhotoData,
        communityId,
        communityName,
        status: 'pending',
        adminNote: '',
        reviewedBy: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (userData.kycStatus !== 'approved') {
        tx.update(userRef, {
          kycStatus: 'pending',
          updatedAt: serverTimestamp(),
        });
      }

      if (!skipMemUpdate) {
        tx.set(userMemRef, {
          communityId,
          status: 'pending',
          role: 'member',
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(roomMemRef, {
          uid: user.uid,
          username: userData.username,
          avatar: userData.avatar || '',
          status: 'pending',
          role: 'member',
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    });

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: 'KYC & Community Request Submitted',
        message: `Your verification for ${communityName} is under review.`,
        type: 'kyc_pending',
        link: '/kyc',
      }),
      pushAdminFeed({
        category: 'kyc',
        actorUid: user.uid,
        actorUsername: String(userData.username),
        summary: `@${userData.username} submitted KYC to join ${communityName}`,
      }),
    ]);

    return { kycId: kycRef.id };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function requestCommunityJoin(params: {
  communityId: string;
  communityName: string;
}): Promise<{ status?: string; requiresKyc?: boolean }> {
  try {
    const user = requireAuthUser();
    const communityId = sanitizeId(params.communityId, 'community');
    const communityName = sanitizeText(params.communityName, 80, communityId);
    const userRef = doc(db, 'users', user.uid);
    const userSnap = await getDoc(userRef);
    if (!userSnap.exists()) throw new Error('Profile not found.');
    const userData = userSnap.data();
    if (userData.banned) throw new Error('Account restricted.');

    if (userData.kycStatus !== 'approved') {
      return { requiresKyc: true };
    }

    const userMemRef = doc(db, 'users', user.uid, 'memberships', communityId);
    const roomRef = doc(db, 'communities_state', communityId);
    const roomMemRef = doc(db, 'communities_state', communityId, 'members', user.uid);
    const joinMsgRef = doc(db, 'communities_state', communityId, 'messages', `sys_join_${user.uid}`);
    const seed = getSeededCommunityCounts(communityId);
    const joinDisplay = String(userData.displayName || userData.username || 'Trader');

    let wasKicked = false;

    await runTransaction(db, async (tx) => {
      const [roomMemSnap, roomSnap, joinMsgSnap] = await Promise.all([
        tx.get(roomMemRef),
        tx.get(roomRef),
        tx.get(joinMsgRef),
      ]);
      const currentStatus = roomMemSnap.exists() ? String(roomMemSnap.data().status || '') : '';
      if (currentStatus === 'approved') return;
      if (currentStatus === 'kicked') {
        wasKicked = true;
        return;
      }

      if (!roomSnap.exists()) {
        tx.set(roomRef, {
          id: communityId,
          name: communityName,
          locked: false,
          memberBase: seed.memberBase,
          onlineBase: seed.onlineBase,
          botCount: 25,
          activityLevel: 'medium',
          rules: 'Respect fellow traders. No spam, phishing links, or unsolicited DMs.',
          pinnedMessage: null,
          leaseHolder: '',
          leaseUntil: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        tx.update(roomRef, {
          memberBase: increment(1),
          updatedAt: serverTimestamp(),
        });
      }

      tx.set(userMemRef, {
        communityId,
        status: 'approved',
        role: 'member',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      tx.set(roomMemRef, {
        uid: user.uid,
        username: userData.username,
        displayName: joinDisplay,
        avatar: userData.avatar || '',
        isBot: false,
        status: 'approved',
        role: 'member',
        joinedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      if (!joinMsgSnap.exists()) {
        tx.set(joinMsgRef, {
          authorId: user.uid,
          authorUsername: 'System',
          authorAvatar: '',
          isAdmin: false,
          isBot: false,
          isSystem: true,
          systemEvent: 'member_join',
          targetUid: user.uid,
          targetUsername: String(userData.username || joinDisplay),
          text: `${joinDisplay} joined the group`,
          visibleAt: Date.now(),
          cancelled: false,
          createdAt: serverTimestamp(),
        });
      }
    });

    if (wasKicked) {
      return { requiresKyc: true };
    }

    await Promise.all([
      createNotification({
        uid: user.uid,
        title: 'Community Access Granted',
        message: `You joined ${communityName}.`,
        type: 'community_approved',
        link: `/communities/${communityId}`,
      }),
      pushAdminFeed({
        category: 'community',
        actorUid: user.uid,
        actorUsername: String(userData.username),
        summary: `@${userData.username} joined ${communityName}`,
      }),
    ]);

    return { status: 'approved' };
  } catch (err) {
    throw asActionError(err);
  }
}

export async function reviewKyc(params: {
  kycId: string;
  decision: 'approved' | 'rejected';
  adminNote?: string;
}): Promise<{ decision: 'approved' | 'rejected' }> {
  try {
    const user = requireAuthUser();
    const kycId = sanitizeId(params.kycId, 'KYC request');
    const decision = params.decision === 'approved' ? 'approved' : 'rejected';
    const adminNote = sanitizeText(params.adminNote, 300, '');

    const kycRef = doc(db, 'kyc_requests', kycId);
    const adminSnap = await getDoc(doc(db, 'users', user.uid));
    const adminUsername = String(adminSnap.data()?.username || 'Admin');

    let targetUid = '';
    let targetUsername = '';
    let communityId = '';
    let communityName = '';

    await runTransaction(db, async (tx) => {
      const kycSnap = await tx.get(kycRef);
      if (!kycSnap.exists()) throw new Error('KYC request not found.');
      const kyc = kycSnap.data();
      if (kyc.status !== 'pending') {
        throw new Error(`This KYC request was already ${kyc.status}.`);
      }

      targetUid = String(kyc.uid);
      targetUsername = String(kyc.username);
      communityId = String(kyc.communityId || 'btc-alpha-desk');
      communityName = String(kyc.communityName || communityId);

      const targetUserRef = doc(db, 'users', targetUid);
      const userMemRef = doc(db, 'users', targetUid, 'memberships', communityId);
      const roomRef = doc(db, 'communities_state', communityId);
      const roomMemRef = doc(db, 'communities_state', communityId, 'members', targetUid);
      const joinMsgRef = doc(db, 'communities_state', communityId, 'messages', `sys_join_${targetUid}`);
      const [targetUserSnap, roomSnap, roomMemSnap, joinMsgSnap] = await Promise.all([
        tx.get(targetUserRef),
        tx.get(roomRef),
        tx.get(roomMemRef),
        tx.get(joinMsgRef),
      ]);
      const seed = getSeededCommunityCounts(communityId);
      const joinDisplay = String(targetUserSnap.data()?.displayName || targetUsername);

      tx.update(kycRef, {
        status: decision,
        adminNote,
        reviewedBy: user.uid,
        updatedAt: serverTimestamp(),
      });

      if (targetUserSnap.exists()) {
        tx.update(targetUserRef, {
          kycStatus: decision,
          updatedAt: serverTimestamp(),
        });
      }

      if (decision === 'approved') {
        if (!roomSnap.exists()) {
          tx.set(roomRef, {
            id: communityId,
            name: communityName,
            locked: false,
            memberBase: seed.memberBase,
            onlineBase: seed.onlineBase,
            botCount: 25,
            activityLevel: 'medium',
            rules: 'Respect fellow traders. No spam, phishing links, or unsolicited DMs.',
            pinnedMessage: null,
            leaseHolder: '',
            leaseUntil: 0,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        } else if (!roomMemSnap.exists() || roomMemSnap.data().status !== 'approved') {
          tx.update(roomRef, {
            memberBase: increment(1),
            updatedAt: serverTimestamp(),
          });
        }

        tx.set(userMemRef, {
          communityId,
          status: 'approved',
          role: 'member',
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        tx.set(roomMemRef, {
          uid: targetUid,
          username: targetUsername,
          displayName: joinDisplay,
          avatar: targetUserSnap.data()?.avatar || '',
          isBot: false,
          status: 'approved',
          role: 'member',
          joinedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        if (!joinMsgSnap.exists()) {
          tx.set(joinMsgRef, {
            authorId: targetUid,
            authorUsername: 'System',
            authorAvatar: '',
            isAdmin: false,
            isBot: false,
            isSystem: true,
            systemEvent: 'member_join',
            targetUid,
            targetUsername,
            text: `${joinDisplay} joined the group`,
            visibleAt: Date.now(),
            cancelled: false,
            createdAt: serverTimestamp(),
          });
        }
      } else {
        tx.set(userMemRef, {
          communityId,
          status: 'rejected',
          role: 'member',
          updatedAt: serverTimestamp(),
        });
        if (roomMemSnap.exists()) {
          tx.delete(roomMemRef);
        }
      }
    });

    if (decision === 'approved' && communityId) {
      try {
        const existingBotsSnap = await getDocs(
          query(collection(db, 'communities_state', communityId, 'members'), where('isBot', '==', true), limit(1))
        );
        if (existingBotsSnap.empty) {
          const botBatch = writeBatch(db);
          const initialBots = BOT_PERSONAS.slice(0, 8);
          for (const bot of initialBots) {
            botBatch.set(doc(db, 'communities_state', communityId, 'members', bot.id), {
              uid: bot.id,
              username: bot.username,
              displayName: bot.username,
              avatar: '',
              isBot: true,
              botStyle: bot.style,
              status: 'approved',
              role: 'member',
              joinedAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            });
          }
          await botBatch.commit();
        }
      } catch {
        // Non-fatal
      }
    }

    await Promise.all([
      createNotification({
        uid: targetUid,
        title: decision === 'approved' ? 'KYC Approved' : 'KYC Rejected',
        message:
          decision === 'approved'
            ? `Your verification was approved! You now have full access to ${communityName}.`
            : `Your KYC submission was declined. ${adminNote || 'Please re-submit clear documents.'}`,
        type: decision === 'approved' ? 'kyc_approved' : 'kyc_rejected',
        link: decision === 'approved' ? `/communities/${communityId}` : '/kyc',
      }),
      pushAuditLog({
        adminUid: user.uid,
        adminUsername,
        action: `kyc_${decision}`,
        targetId: kycId,
        details: `${decision} KYC for @${targetUsername} (${communityName})${adminNote ? ` — ${adminNote}` : ''}`,
      }),
      pushAdminFeed({
        category: 'kyc',
        actorUid: user.uid,
        actorUsername: adminUsername,
        summary: `Admin @${adminUsername} ${decision} KYC for @${targetUsername}`,
      }),
    ]);

    return { decision };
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
