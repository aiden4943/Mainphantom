import React, { useEffect, useState } from 'react';
import { Camera, LogOut, Save, Shield, UserCheck } from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { UserAvatar } from '../components/Avatar';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { useToast } from '../components/Toast';
import { useAuth } from '../hooks/useAuth';
import { db } from '../lib/firebase';
import { compressImageFile } from '../lib/imageCompress';

export const SettingsPage: React.FC = () => {
  const { user, profile, logOut } = useAuth();
  const { showToast } = useToast();

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [bio, setBio] = useState('');
  const [avatar, setAvatar] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [notifsEnabled, setNotifsEnabled] = useState(true);
  const [theme, setTheme] = useState<'dark' | 'midnight'>('dark');
  const [language, setLanguage] = useState('en');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!profile) return;
    setUsername(profile.username || '');
    setDisplayName(profile.displayName || '');
    setBio(profile.bio || '');
    setAvatar(profile.avatar || '');
    setCurrency(profile.preferences?.currency || 'USD');
    setNotifsEnabled(profile.preferences?.notifications ?? true);
    setTheme(profile.preferences?.theme === 'midnight' ? 'midnight' : 'dark');
    setLanguage(profile.preferences?.language || 'en');
  }, [profile]);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file, {
        maxWidth: 320,
        maxHeight: 320,
        quality: 0.72,
        maxBytes: 95_000,
      });
      setAvatar(compressed);
      showToast('Photo prepared. Tap Save Changes to apply.', 'info');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to process avatar.', 'error');
    } finally {
      e.target.value = '';
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const cleanUsername = username.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
    if (cleanUsername.length < 2 || cleanUsername.length > 32) {
      showToast('Username must be 2 to 32 letters, numbers, or underscores.', 'error');
      return;
    }

    setSaving(true);
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        username: cleanUsername,
        displayName: displayName.trim().slice(0, 64) || cleanUsername,
        bio: bio.trim().slice(0, 240),
        avatar,
        preferences: {
          currency,
          notifications: notifsEnabled,
          theme,
          language,
        },
        updatedAt: serverTimestamp(),
      });
      showToast('Profile settings saved.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to save settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto p-4 lg:p-6 space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Account Settings</h1>
        <p className="text-sm text-zinc-400">
          Customize your trader handle, profile photo, alerts, and workspace preferences.
        </p>
      </div>

      <form
        onSubmit={(e) => void handleSave(e)}
        className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 sm:p-6 space-y-5"
      >
        {/* Avatar Row */}
        <div className="flex flex-wrap items-center gap-4">
          <UserAvatar
            src={avatar}
            name={displayName || username || 'Trader'}
            size="lg"
            color="#AB9FF2"
          />
          <div className="space-y-1.5">
            <label className="min-h-[40px] px-4 rounded-xl bg-[#1C1C26] border border-[#2C2C3D] hover:border-[#AB9FF2] text-xs font-semibold inline-flex items-center gap-2 cursor-pointer">
              <Camera className="w-4 h-4 text-[#AB9FF2]" />
              <span>Change Avatar</span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => void handleAvatarUpload(e)}
                className="hidden"
              />
            </label>
            <p className="text-[11px] text-zinc-500">JPG, PNG, or WebP automatically compressed.</p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-400">Username (@handle)</label>
            <input
              type="text"
              required
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-400">Display Name</label>
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="w-full min-h-[46px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-400">Trader Bio</label>
          <textarea
            rows={2}
            maxLength={240}
            value={bio}
            onChange={(e) => setBio(e.target.value)}
            placeholder="Intraday BTC & FX trader..."
            className="w-full rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] p-3.5 text-base sm:text-sm text-white focus:outline-none focus:border-[#AB9FF2]"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-400">Display Currency</label>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value)}
              className="w-full min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-base sm:text-sm text-white"
            >
              <option value="USD">USD ($)</option>
              <option value="EUR">EUR (€)</option>
              <option value="GBP">GBP (£)</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-400">Theme</label>
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value === 'midnight' ? 'midnight' : 'dark')}
              className="w-full min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-base sm:text-sm text-white"
            >
              <option value="dark">Obsidian Dark</option>
              <option value="midnight">Midnight</option>
            </select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-zinc-400">Language</label>
            <select
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="w-full min-h-[44px] rounded-2xl bg-[#1C1C26] border border-[#2C2C3D] px-3 text-base sm:text-sm text-white"
            >
              <option value="en">English</option>
              <option value="es">Español</option>
              <option value="fr">Français</option>
            </select>
          </div>
        </div>

        <label className="flex items-center justify-between rounded-2xl bg-[#1C1C26] p-3.5 cursor-pointer">
          <div>
            <div className="text-sm font-medium">Real-Time Alerts</div>
            <div className="text-xs text-zinc-400">Trade fills, signal drops, and community mentions</div>
          </div>
          <input
            type="checkbox"
            checked={notifsEnabled}
            onChange={(e) => setNotifsEnabled(e.target.checked)}
            className="w-5 h-5 accent-[#AB9FF2]"
          />
        </label>

        <button
          type="submit"
          disabled={saving}
          className="w-full min-h-[48px] rounded-2xl bg-[#AB9FF2] hover:bg-[#9687EB] text-[#0B0B0F] font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
        >
          <Save className="w-4 h-4" />
          <span>{saving ? 'Saving...' : 'Save Changes'}</span>
        </button>
      </form>

      {/* Active Google Session & PWA */}
      <div className="rounded-3xl bg-[#14141B] border border-[#23232F] p-5 space-y-4">
        <div className="flex items-center gap-2 font-semibold text-sm">
          <Shield className="w-4 h-4 text-[#22C55E]" />
          <h2>Active Session &amp; App</h2>
        </div>

        <div className="rounded-2xl bg-[#1C1C26] p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <UserCheck className="w-5 h-5 text-[#22C55E] shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">{user?.email || 'Google Account'}</div>
              <div className="text-[11px] font-mono-tabular text-zinc-400 truncate">
                UID: {user?.uid}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void logOut()}
            className="min-h-[40px] px-4 rounded-xl bg-red-500/10 text-red-400 hover:bg-red-500/20 text-xs font-semibold flex items-center gap-1.5"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>

        <PWAInstallButton />
      </div>
    </div>
  );
};
