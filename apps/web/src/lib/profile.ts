export type UserProfile = {
  clientId: string;
  name: string;
  avatar: string;
};

export const AVATAR_CHOICES = [
  '🦊',
  '🐱',
  '🐼',
  '🐻',
  '🐨',
  '🦁',
  '🐸',
  '🐙',
  '🦋',
  '🌙',
] as const;

const STORAGE_KEY = 'wt_profile_v1';

function generateClientId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function loadProfile(): UserProfile {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserProfile>;
      if (
        typeof parsed.clientId === 'string' &&
        parsed.clientId.length >= 8 &&
        typeof parsed.name === 'string' &&
        typeof parsed.avatar === 'string'
      ) {
        return {
          clientId: parsed.clientId,
          name: parsed.name.trim() || 'Зритель',
          avatar: parsed.avatar || AVATAR_CHOICES[0],
        };
      }
    }
  } catch {
    // Ignore storage errors and create fresh profile.
  }

  const created: UserProfile = {
    clientId: generateClientId(),
    name: 'Зритель',
    avatar: AVATAR_CHOICES[0],
  };
  saveProfile(created);
  return created;
}

export function saveProfile(profile: UserProfile): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(profile));
  } catch {
    // Ignore storage quota errors.
  }
}
