import type { CoreDifference } from '../rust_engine/comparing_core.js';
import { downloadText } from './download_text.js';
import type { EngineView } from './engine_switch.js';

/**
 * What a page that asked for the Rust engine shows of it, in plain DOM over
 * the title and the game alike: a small label with the engine that plays, and
 * a notice that stays until it is clicked away. The label brings it back.
 */
export function engineNotice(parent: HTMLElement = document.body): EngineView {
    const label = document.createElement('button');
    label.id = 'nova-engine-label';
    label.type = 'button';
    label.style.cssText = [
        'position:fixed', 'left:50%', 'top:4px', 'transform:translateX(-50%)',
        'z-index:2147483600', 'padding:2px 8px', 'background:rgba(16,16,20,0.75)',
        'color:#c8c8d0', 'font:11px/1.4 sans-serif', 'border:1px solid #3a3a44',
        'border-radius:4px',
    ].join(';');
    let box: HTMLElement | undefined;
    let last: Parameters<EngineView['notice']> | undefined;
    const close = () => {
        box?.remove();
        box = undefined;
    };
    const view: EngineView = {
        label(text) {
            label.textContent = text;
            if (!label.isConnected) {
                parent.appendChild(label);
            }
            label.style.cursor = last ? 'pointer' : 'default';
        },
        notice(...shown) {
            const [text, report, closed] = shown;
            last = [text, report];
            label.style.cursor = 'pointer';
            close();
            if (closed) {
                return;
            }
            box = document.createElement('div');
            box.id = 'nova-engine-notice';
            box.setAttribute('role', 'status');
            box.style.cssText = [
                'position:fixed', 'left:50%', 'top:32px', 'transform:translateX(-50%)',
                'width:max-content', 'max-width:min(560px, calc(100vw - 32px))',
                'box-sizing:border-box', 'z-index:2147483600',
                'padding:10px 14px', 'background:rgba(16,16,20,0.92)', 'color:#e8e8ea',
                'font:14px/1.45 sans-serif', 'border:1px solid #3a3a44', 'border-radius:6px',
            ].join(';');
            const words = document.createElement('div');
            words.textContent = text;
            box.appendChild(words);
            const buttons = document.createElement('div');
            buttons.style.cssText = 'margin-top:8px;text-align:right';
            const add = (name: string, id: string, onClick: () => void) => {
                const button = document.createElement('button');
                button.type = 'button';
                button.id = id;
                button.textContent = name;
                button.style.cssText = 'margin-left:8px;font:13px sans-serif;padding:3px 10px';
                button.addEventListener('click', () => {
                    onClick();
                    // Or the next Return or space of the game presses it.
                    button.blur();
                });
                buttons.appendChild(button);
            };
            if (report) {
                add('Save the report...', 'nova-engine-report',
                    () => downloadText(report.report, report.fileName));
            }
            add('Close', 'nova-engine-close', close);
            box.appendChild(buttons);
            parent.appendChild(box);
        },
    };
    label.addEventListener('click', () => {
        label.blur();
        if (box) {
            close();
        } else if (last) {
            view.notice(...last);
        }
    });
    return view;
}
