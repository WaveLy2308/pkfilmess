export function generateRoomCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  let code = '';
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `PK-${code}`;
}

export function formatTime(seconds) {
  if (isNaN(seconds) || seconds === null) return '00:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  
  if (hrs > 0) {
    return `${hrs.toString().padStart(2, '0')}:${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function fixMojibake(str) {
  if (!str || typeof str !== 'string') return '';
  let result = str;
  if (/[\u00C2\u00C3][\u0080-\u00BF]/.test(result)) {
    try {
      result = decodeURIComponent(escape(result));
    } catch (e) {
      const replacements = {
        '\u00C3\u00A1': '\u00E1', '\u00C3\u00A2': '\u00E2', '\u00C3\u00A3': '\u00E3', '\u00C3\u00A0': '\u00E0',
        '\u00C3\u00A9': '\u00E9', '\u00C3\u00AA': '\u00EA', '\u00C3\u00AD': '\u00ED', '\u00C3\u00B3': '\u00F3',
        '\u00C3\u00B4': '\u00F4', '\u00C3\u00B5': '\u00F5', '\u00C3\u00BA': '\u00FA', '\u00C3\u00A7': '\u00E7',
        '\u00C3\u0081': '\u00C1', '\u00C3\u0082': '\u00C2', '\u00C3\u0083': '\u00C3', '\u00C3\u0089': '\u00C9',
        '\u00C3\u008A': '\u00CA', '\u00C3\u008D': '\u00CD', '\u00C3\u0093': '\u00D3', '\u00C3\u0094': '\u00D4',
        '\u00C3\u0095': '\u00D5', '\u00C3\u009A': '\u00DA', '\u00C3\u0087': '\u00C7'
      };
      for (const [bad, good] of Object.entries(replacements)) {
        result = result.split(bad).join(good);
      }
    }
  }
  result = result.replace(/\s*-\s*PK\s*$/gi, '');
  return result.trim();
}

export function getInitialsAvatar(name = 'PK') {
  const text = (name || 'PK')
    .trim()
    .split(/\s+/)
    .map(n => n[0])
    .slice(0, 2)
    .join('')
    .toUpperCase() || 'PK';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100"><defs><linearGradient id="pk-grad" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" style="stop-color:%236A5ACD;stop-opacity:1"/><stop offset="100%" style="stop-color:%23ec4899;stop-opacity:1"/></linearGradient></defs><circle cx="50" cy="50" r="50" fill="url(%23pk-grad)"/><text x="50" y="54" font-family="sans-serif" font-size="38" font-weight="900" fill="%23ffffff" text-anchor="middle" dominant-baseline="middle">${text}</text></svg>`;
  return `data:image/svg+xml;utf8,${svg}`;
}

export function syncSidebarProfile() {
  const profilePics = document.querySelectorAll('.profile-pic, #sidebarProfilePic, #sidebarUserPic, #playerProfileOverlayImg');
  const profileNames = document.querySelectorAll('#sidebarProfileName, #sidebarUserName');

  let user = null;
  try {
    const stored = localStorage.getItem('pk_user') || localStorage.getItem('user_profile');
    if (stored) user = JSON.parse(stored);
  } catch (e) {}

  if (user) {
    const name = user.displayName || user.nome || user.email || 'Usuário';
    const avatar = (user.photoURL || user.avatar || user.foto) ? (user.photoURL || user.avatar || user.foto) : (window.getInitialsAvatar ? window.getInitialsAvatar(name) : '');

    profilePics.forEach(pic => {
      if (pic) pic.src = avatar;
    });
    profileNames.forEach(span => {
      if (span && span.id !== 'userName') span.textContent = name;
    });
  } else {
    const defaultAvatar = window.getInitialsAvatar ? window.getInitialsAvatar('PK') : '';
    profilePics.forEach(pic => {
      if (pic) pic.src = defaultAvatar;
    });
    profileNames.forEach(span => {
      if (span && span.id !== 'userName') span.textContent = 'Meu Perfil';
    });
  }
}

if (typeof window !== 'undefined') {
  window.getInitialsAvatar = getInitialsAvatar;
  window.syncSidebarProfile = syncSidebarProfile;
  document.addEventListener('DOMContentLoaded', () => {
    syncSidebarProfile();
  });
}
