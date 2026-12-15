import { animate } from 'motion';

const form = document.getElementById('demo') as HTMLFormElement;
const amount = document.getElementById('amount') as HTMLInputElement;
const shown = document.getElementById('shown')!;
const result = document.getElementById('result')!;
const title = result.querySelector('strong')!;
const why = result.querySelector('p')!;
const still = matchMedia('(prefers-reduced-motion: reduce)');

// The same order as the policy engine: refusals first, then the approval threshold.
function decide(naira: number, known: boolean): [kind: string, title: string, why: string] {
  if (!known) return ['no', 'Denied', 'You have not added this payee, so the agent cannot pay it.'];
  if (naira > 1_000_000) return ['no', 'Denied', 'It is over the most you allow for one payment. Approving it would not help.'];
  if (naira > 500_000) return ['wait', 'Waiting for you', 'You have 15 minutes to approve or deny it. If you do nothing, it is not paid.'];
  return ['pay', 'Sent to Kora', 'It is within your limits, so the agent does not need to wait for you.'];
}

function update(event?: Event) {
  const naira = Number(amount.value);
  const text = `₦${naira.toLocaleString('en-NG')}`;
  const known = new FormData(form).get('payee') === 'known';
  const next = decide(naira, known);
  shown.textContent = text;
  amount.setAttribute('aria-valuetext', text);
  if (title.textContent === next[1] && why.textContent === next[2]) return;
  result.className = `result ${next[0]}`;
  title.textContent = next[1];
  why.textContent = next[2];
  if (!event || still.matches) return;
  // Each answer moves its own way: sent flies in, waiting settles, denied shakes.
  if (next[0] === 'no') animate(result, { x: [0, -12, 10, -6, 4, 0], y: 0, scale: 1 }, { duration: 0.4 });
  else if (next[0] === 'wait') animate(result, { scale: [0.94, 1], x: 0, y: 0 }, { type: 'spring', bounce: 0.5, duration: 0.6 });
  else animate(result, { x: 0, y: [26, 0], scale: 1 }, { type: 'spring', bounce: 0.35, duration: 0.6 });
}

form.addEventListener('input', update);
form.addEventListener('submit', (event) => event.preventDefault());
update();
