{
  // Added here, so nobody sees a copy button that cannot work without JavaScript.
  const ICON = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><g class="off"><rect x="7" y="7" width="10" height="10" rx="2"/><path d="M13 7V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/></g><path class="on" d="m4 10.5 4 4 8-9"/></svg>';
  const copied = Object.assign(document.createElement('p'), { className: 'sr' });
  copied.setAttribute('role', 'status');
  document.body.append(copied);
  const copyText = async (text) => {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Older browsers, and pages opened without https.
      const box = Object.assign(document.createElement('textarea'), { value: text, className: 'sr', readOnly: true });
      document.body.append(box);
      const focused = document.activeElement;
      box.select();
      const worked = document.execCommand('copy');
      box.remove();
      focused?.focus({ preventScroll: true });
      return worked;
    }
  };
  for (const code of document.querySelectorAll('pre code, th code')) {
    const block = code.closest('pre');
    const what = block ? (block.getAttribute('aria-label') ?? code.textContent) : code.textContent;
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'copy', innerHTML: ICON });
    button.setAttribute('aria-label', `Copy ${what}`);
    button.title = 'Copy';
    let timer;
    button.addEventListener('click', async () => {
      const worked = await copyText(code.textContent);
      button.classList.toggle('done', worked);
      button.title = worked ? 'Copied' : 'Could not copy. Select the text instead.';
      copied.textContent = '';
      requestAnimationFrame(() => { copied.textContent = button.title; });
      clearTimeout(timer);
      timer = setTimeout(() => { button.classList.remove('done'); button.title = 'Copy'; }, 2000);
    });
    if (block) {
      const frame = Object.assign(document.createElement('div'), { className: 'code' });
      block.replaceWith(frame);
      frame.append(block, button);
    } else {
      code.after(button);
    }
  }
}
