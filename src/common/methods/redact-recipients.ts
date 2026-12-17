/**
 * Removes email addresses and phone numbers from text bound for application
 * logs. Servers often echo the recipient in a rejection ("550 <ana@x.io>: no
 * such user"); the Message log keeps that for admins, the logs must not.
 */
export function redactRecipients(text: string): string {
  return text
    .replace(/[^\s<>"'(),;:]+@[^\s<>"'(),;:]+/g, '<address>')
    .replace(/\+?\d[\d\s-]{6,}\d/g, '<number>');
}
