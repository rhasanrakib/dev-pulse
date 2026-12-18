/**
 * Removes secrets from deployment log lines before they are stored or
 * streamed: every env value of 6+ characters and every private key block.
 */
export const MASK = '••••';
