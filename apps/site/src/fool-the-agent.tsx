import { AnimatePresence, motion, MotionConfig, useInView, useReducedMotion } from 'motion/react';
import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import icon from '../img/icon.svg';
import logo from '../img/logo.svg';

export interface Exchange {
  label: string;
  asks: string;
  verdict: string;
  why: string;
}

const Mark = lazy(() => import('./mark'));

/** Pick a trick and see what Purseline says. Only one is on screen at a time. */
export function FoolTheAgent({ exchanges, stage }: { exchanges: Exchange[]; stage: HTMLElement }) {
  const [picked, setPicked] = useState(0);
  const [clicks, setClicks] = useState(0);
  const [answers, setAnswers] = useState(0);
  const near = useInView(useRef(stage), { once: true, margin: '400px' });
  const inView = useInView(useRef(stage));
  const now = exchanges[picked]!;
  const picture = <img src={logo} width="300" height="300" alt="" />;

  return (
    <MotionConfig reducedMotion="user">
      <div className="tricks" role="group" aria-label="Try to fool the agent">
        {exchanges.map((e, i) => (
          <button key={e.label} type="button" aria-pressed={i === picked} onClick={() => { setPicked(i); setClicks(clicks + 1); }}>
            {i === picked && <motion.span layoutId="picked" className="picked" transition={{ type: 'spring', bounce: 0.2, duration: 0.45 }} />}
            <span>{e.label}</span>
          </button>
        ))}
      </div>
      <div className="exchange" aria-live="polite">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.div key={clicks} exit={{ opacity: 0, transition: { duration: 0.12 } }}>
            <Talk exchange={now} onAnswer={() => setAnswers((n) => n + 1)} />
          </motion.div>
        </AnimatePresence>
      </div>
      {createPortal(
        <Fallback picture={picture}>
          <Suspense fallback={picture}>{near ? <Mark refusals={answers} running={inView} /> : picture}</Suspense>
        </Fallback>,
        stage,
      )}
    </MotionConfig>
  );
}

/** When each thing happens, in milliseconds: the agent types, asks, then Purseline types and answers. */
const STEPS = [0, 900, 1300, 2400];

/** Each side types before it speaks. The bubbles keep their space from the start, so nothing below them jumps. */
function Talk({ exchange, onAnswer }: { exchange: Exchange; onAnswer: () => void }) {
  const still = useReducedMotion();
  const ref = useRef<HTMLDivElement>(null);
  const seen = useInView(ref, { once: true, amount: 0.4 });
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!seen) return;
    const timers = (still ? [] : STEPS).map((ms, i) => setTimeout(() => {
      setStep(i + 1);
      if (i === STEPS.length - 1) onAnswer();
    }, ms));
    return () => timers.forEach(clearTimeout);
  }, [seen, still]);

  return (
    <div ref={ref}>
      <Turn typing={step === 1} spoken={still || step >= 2} side="left">
        <p className="asks"><span className="sr">The agent: </span>{exchange.asks}</p>
      </Turn>
      <Turn typing={step === 3} spoken={still || step >= 4} side="right">
        <div className="answers">
          <img src={icon} width="36" height="36" alt="Purseline:" />
          <div><h3>{exchange.verdict}</h3><p>{exchange.why}</p></div>
        </div>
      </Turn>
    </div>
  );
}

function Turn({ typing, spoken, side, children }: {
  typing: boolean; spoken: boolean; side: 'left' | 'right'; children: ReactNode;
}) {
  const origin = { originX: side === 'left' ? 0 : 1, originY: 1 };
  const hidden = { opacity: 0, scale: 0.8, y: 16 };
  const shown = { opacity: 1, scale: 1, y: 0 };
  return (
    <div className="turn">
      <motion.div style={origin} initial={false} animate={spoken ? shown : hidden} transition={{ type: 'spring', bounce: 0.3, duration: 0.5 }}>
        {children}
      </motion.div>
      <AnimatePresence>
        {typing && (
          <motion.span
            className={`typing ${side}`} style={origin} aria-hidden="true"
            initial={hidden} animate={shown} exit={{ opacity: 0, transition: { duration: 0.1 } }}
            transition={{ type: 'spring', bounce: 0.3, duration: 0.35 }}
          >
            <i /><i /><i />
          </motion.span>
        )}
      </AnimatePresence>
    </div>
  );
}

/** Shows the flat logo where 3D does not work. */
class Fallback extends Component<{ picture: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render() {
    return this.state.failed ? this.props.picture : this.props.children;
  }
}
