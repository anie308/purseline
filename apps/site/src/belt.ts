/** Turns the list of fintechs into a moving belt. It stays a plain list for anyone who asked for less motion. */
const belt = document.querySelector<HTMLElement>('.belt')!;
const list = belt.querySelector('ul')!;

if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
  const track = Object.assign(document.createElement('div'), { className: 'track' });
  const copy = list.cloneNode(true) as HTMLElement;
  copy.setAttribute('aria-hidden', 'true'); // read out once, not twice
  belt.append(track);
  track.append(list, copy);
  belt.classList.add('moving');

  const pause = Object.assign(document.createElement('button'), { type: 'button', className: 'pause', textContent: 'Pause logos' });
  pause.addEventListener('click', () => {
    pause.textContent = belt.classList.toggle('paused') ? 'Move logos' : 'Pause logos';
  });
  belt.nextElementSibling!.append(pause);
}
