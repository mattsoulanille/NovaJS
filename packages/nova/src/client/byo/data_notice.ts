/**
 * A plain DOM notice over the game for the bring-your-own-data messages
 * (docs/byo_data.md): a room that runs other game files, a join the relay
 * refused. Several lines (the files that differ), so not the one-line
 * in-game status message. Disappears after `ms`, or on a click.
 */
const NOTICE_ID = 'nova-data-notice';

export function showDataNotice(lines: readonly string[], ms = 15_000): void {
    if (typeof document === 'undefined' || lines.length === 0) {
        return;
    }
    console.warn(lines.join('\n'));
    document.getElementById(NOTICE_ID)?.remove();
    const box = document.createElement('div');
    box.id = NOTICE_ID;
    box.setAttribute('role', 'status');
    box.style.cssText = [
        'position:fixed', 'left:50%', 'bottom:24px', 'transform:translateX(-50%)',
        'max-width:min(720px, calc(100vw - 32px))', 'z-index:2147483646',
        'padding:12px 16px', 'background:rgba(16,16,20,0.92)', 'color:#e8e8ea',
        'font:14px/1.45 sans-serif', 'border:1px solid #3a3a44',
        'border-radius:6px', 'cursor:pointer', 'white-space:pre-wrap',
    ].join(';');
    const [title, ...rest] = lines;
    const heading = document.createElement('div');
    heading.style.fontWeight = '600';
    heading.textContent = title;
    box.appendChild(heading);
    for (const line of rest) {
        const row = document.createElement('div');
        row.style.opacity = '0.85';
        row.textContent = line;
        box.appendChild(row);
    }
    box.addEventListener('click', () => box.remove());
    document.body.appendChild(box);
    setTimeout(() => box.remove(), ms);
}
