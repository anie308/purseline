import { createRoot } from 'react-dom/client';
import './belt';
import './hero';
import './payment-demo';
import { FoolTheAgent, type Exchange } from './fool-the-agent';

// The exchanges live in the HTML, so they can be read without JavaScript.
const talk = document.getElementById('talk')!;
const stage = document.getElementById('stage')!;
const exchanges = [...talk.querySelectorAll('li')].map((li): Exchange => ({
  label: li.dataset.label!,
  asks: li.querySelector('.asks')!.lastChild!.textContent!,
  verdict: li.querySelector('h3')!.textContent!,
  why: li.querySelector('.answers p')!.textContent!,
}));
stage.replaceChildren(); // React draws the logo from here on
createRoot(talk).render(<FoolTheAgent exchanges={exchanges} stage={stage} />);
