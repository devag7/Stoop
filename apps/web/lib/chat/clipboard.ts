/**
 * Copy text, and say whether it worked.
 *
 * `navigator.clipboard` exists only in a secure context — https, or localhost —
 * and a self-hosted install reached over a plain-HTTP LAN address is neither.
 * The old `execCommand` path still works there, so it is the fallback rather
 * than a "Copy" button that silently does nothing on exactly the installs that
 * have no other way to share a link.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Permission denied or the document lost focus: try the other way.
  }

  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none';
  document.body.appendChild(field);
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
  }
}
