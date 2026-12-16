import fs from 'fs';
import path from 'path';

function readAppletConfigFallback(): { projectId: string; firestoreDatabaseId: string } {
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as {
        projectId?: string;
        firestoreDatabaseId?: string;
      };
      return {
        projectId: String(parsed.projectId || '').trim(),
        firestoreDatabaseId: String(parsed.firestoreDatabaseId || '(default)').trim() || '(default)',
      };
    }
  } catch {
    // Ignore missing/unreadable fallback config
  }
  return { projectId: '', firestoreDatabaseId: '(default)' };
}

export function getFirebaseProjectIdFromEnv(): string {
  const appletFallback = readAppletConfigFallback();
  return (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.VITE_FIREBASE_PROJECT_ID ||
    appletFallback.projectId ||
    ''
  ).trim();
}

export function getFirebaseDatabaseIdFromEnv(): string {
  const appletFallback = readAppletConfigFallback();
  const dbId = (
    process.env.FIREBASE_DATABASE_ID ||
    process.env.VITE_FIREBASE_DATABASE_ID ||
    appletFallback.firestoreDatabaseId ||
    '(default)'
  ).trim();
  return dbId || '(default)';
}
