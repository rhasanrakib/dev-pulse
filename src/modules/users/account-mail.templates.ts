/** The emails Dev Pulse sends about accounts: plain text plus simple HTML. */

const esc = (v: string) =>
  v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export interface AccountEmail {
  subject: string;
  text: string;
  html: string;
}

function html(lines: string[], link?: { url: string; label: string }): string {
  const body = lines.map((l) => `<p style="margin:0 0 14px">${esc(l)}</p>`).join('');
  const button = link
    ? `<p style="margin:20px 0"><a href="${esc(link.url)}" style="background:#2563eb;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${esc(link.label)}</a></p>` +
      `<p style="margin:0 0 14px;color:#555;font-size:13px">Or open this link: <br><a href="${esc(link.url)}" style="color:#2563eb;word-break:break-all">${esc(link.url)}</a></p>`
    : '';
  return `<!DOCTYPE html><html><body style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#111;font-size:15px;line-height:1.5;max-width:520px;margin:24px auto;padding:0 16px">${body}${button}<p style="margin:24px 0 0;color:#777;font-size:12px">Dev Pulse</p></body></html>`;
}

export function inviteEmail(p: { inviter: string; role: string; url: string; days: number }): AccountEmail {
  const lines = [
    `${p.inviter} invited you to Dev Pulse as ${p.role}.`,
    `Choose a password to accept. The link works once and expires in ${p.days} days.`,
  ];
  return {
    subject: 'You are invited to Dev Pulse',
    text: `${lines.join('\n\n')}\n\nAccept: ${p.url}\n\nIf you weren't expecting this, ignore this email.\n`,
    html: html([...lines], { url: p.url, label: 'Accept invitation' }) ,
  };
}

export function resetEmail(p: { url: string; minutes: number }): AccountEmail {
  const lines = [
    'Someone asked to reset the password of your Dev Pulse account.',
    `Choose a new one with the link below. It works once and expires in ${p.minutes} minutes.`,
    "If it wasn't you, ignore this email: your password stays the same.",
  ];
  return {
    subject: 'Reset your Dev Pulse password',
    text: `${lines[0]}\n\n${lines[1]}\n\nReset: ${p.url}\n\n${lines[2]}\n`,
    html: html(lines, { url: p.url, label: 'Choose a new password' }),
  };
}

export function passwordChangedEmail(p: { when: string }): AccountEmail {
  const lines = [
    `The password of your Dev Pulse account was changed on ${p.when}, and every session was signed out.`,
    "If you didn't do this, ask an Owner to reset your password straight away.",
  ];
  return { subject: 'Your Dev Pulse password was changed', text: `${lines.join('\n\n')}\n`, html: html(lines) };
}

export function testEmail(): AccountEmail {
  const lines = ['This is a test from Dev Pulse. Invitations and password resets will be sent like this.'];
  return { subject: 'Dev Pulse account email test', text: `${lines[0]}\n`, html: html(lines) };
}
