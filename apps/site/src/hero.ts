import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
  // The receipts print one at a time, in short jerks like a POS machine, then the headline is underlined.
  gsap.timeline()
    .from('.receipt', { yPercent: 101, duration: 0.9, ease: 'steps(9)', stagger: 0.45 }, 0.2)
    .from('.mark', { backgroundSize: '0% 0.2em', duration: 0.8, ease: 'power2.inOut' }, 0.5);

  // The photos drift behind their receipts as the page scrolls.
  gsap.to('.shot img', { yPercent: 9, ease: 'none', scrollTrigger: { trigger: '.collage', start: 'top top+=100', end: 'bottom top', scrub: 0.6 } });
});
gsap.matchMedia().add('(prefers-reduced-motion: no-preference) and (min-width: 941px)', () => {
  // The owner's panel rises to meet the builder's.
  gsap.from('.who .owner', { y: 90, ease: 'none', scrollTrigger: { trigger: '.who', start: 'top bottom', end: 'top 45%', scrub: 0.6 } });
});
document.documentElement.classList.remove('arriving');
