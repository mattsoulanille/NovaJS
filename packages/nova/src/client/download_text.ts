/** Hands the player `text` as a file. */
export function downloadText(text: string, filename: string): void {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    // Give the click a turn to start the download before revoking.
    setTimeout(() => URL.revokeObjectURL(url), 0);
}
