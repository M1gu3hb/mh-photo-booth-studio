import { createHash } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  PHONE_CSS_HASH,
  PHONE_JS_HASH,
  phonePageCsp,
  renderPhonePage
} from '../../src/main/services/remote/phonePage';
import { PHONE_CSS } from '../../src/main/services/remote/phoneStyle';
import { PHONE_JS } from '../../src/main/services/remote/phoneScript';

function inlineBlock(html: string, tag: 'script' | 'style'): string[] {
  const re = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`, 'g');
  return [...html.matchAll(re)].map((m) => m[1] ?? '');
}

const sha = (text: string): string => `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;

describe('phone remote page', () => {
  const html = renderPhonePage();

  it('has exactly one inline script and style whose hashes are in the CSP', () => {
    const scripts = inlineBlock(html, 'script');
    const styles = inlineBlock(html, 'style');
    expect(scripts).toHaveLength(1);
    expect(styles).toHaveLength(1);
    expect(scripts[0]).toBe(PHONE_JS);
    expect(styles[0]).toBe(PHONE_CSS);
    expect(sha(scripts[0] ?? '')).toBe(PHONE_JS_HASH);
    expect(sha(styles[0] ?? '')).toBe(PHONE_CSS_HASH);

    const csp = phonePageCsp('192.168.1.10:41890');
    expect(csp).toContain(`script-src '${PHONE_JS_HASH}'`);
    expect(csp).toContain(`style-src '${PHONE_CSS_HASH}'`);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('connect-src ws://192.168.1.10:41890');
    expect(csp).toContain('img-src data:');
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('uses no inline handlers, style attributes, innerHTML or eval', () => {
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/\sstyle\s*=/i);
    expect(PHONE_JS).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    expect(PHONE_JS).not.toMatch(/\beval\s*\(|new Function|setTimeout\(\s*['"]/);
    expect(PHONE_JS).not.toContain('`');
    expect(PHONE_JS).not.toContain('</script');
    expect(PHONE_CSS).not.toContain('</style');
  });

  it('loads nothing from outside the page', () => {
    expect(html).not.toMatch(/(src|href)\s*=\s*["']?(https?:)?\/\//i);
    expect(PHONE_CSS).not.toMatch(/@import|url\(/i);
    expect(PHONE_JS).not.toMatch(/https?:\/\//);
    expect(PHONE_JS).not.toMatch(/fetch\(|XMLHttpRequest|localStorage/);
  });

  it('defines every color as a custom property at the top of the stylesheet', () => {
    const rootEnd = PHONE_CSS.indexOf('}');
    expect(PHONE_CSS.trimStart().startsWith(':root')).toBe(true);
    const rules = PHONE_CSS.slice(rootEnd + 1);
    expect(rules).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(rules).not.toMatch(/rgba?\(|hsla?\(/i);
  });

  it('offers the five commands and nothing else', () => {
    const commands = [...html.matchAll(/data-cmd="([^"]+)"/g)].map((m) => m[1]);
    expect(commands.sort()).toEqual(['photo.next', 'photo.print', 'photo.start', 'video.start', 'video.stop']);
    for (const label of ['Tomar foto', 'Imprimir', 'Siguiente', 'Iniciar video', 'Detener video']) {
      expect(html).toContain(`>${label}</button>`);
    }
  });

  it('is Spanish, mobile-ready and keeps the PIN out of requests', () => {
    expect(html).toContain('<html lang="es-MX">');
    expect(html).toContain('name="viewport"');
    expect(PHONE_JS).toContain('sessionStorage');
    expect(PHONE_JS).toContain('history.replaceState');
    expect(PHONE_JS).toContain("'/ws'");
    // The PIN only travels inside the WebSocket auth message, never in a URL.
    expect(PHONE_JS).not.toMatch(/\/ws\?|\?pin=/);
  });
});
