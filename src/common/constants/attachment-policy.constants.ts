/** Attachment rules shared by the API and the admin Compose form. */
export const MAX_ATTACHMENTS = 10;

export const MAX_FILENAME_LENGTH = 200;

/** Executable and script types that mail filters reject or that carry malware. */
export const BLOCKED_ATTACHMENT_EXTENSIONS = [
  'exe', 'bat', 'cmd', 'com', 'js', 'jse', 'vbs', 'vbe', 'scr', 'msi',
  'ps1', 'jar', 'pif', 'cpl', 'hta', 'wsf', 'lnk',
];
