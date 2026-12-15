import { AnimatePresence, motion, MotionConfig, useInView } from 'motion/react';
import { Component, lazy, Suspense, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import icon from '../img/icon.svg';
import logo from '../img/logo.svg';

export interface Exchange {
  label: string;
  asks: string;
  verdict: string;
  why: string;
}

const Oga = lazy(() => import('./oga'));

/** Pick a trick and see what AskOga says. Only one is on screen at a time. */
export function FoolTheAgent({ exchanges, stage }: { exchanges: Exchange[]; stage: HTMLElement }) {
  const [picked, setPicked] = useState(0);
  const [clicks, setClicks] = useState(0);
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
          <motion.div key={picked} exit={{ opacity: 0, transition: { duration: 0.12 } }}>
            <motion.p
              className="asks" style={{ originX: 0, originY: 1 }}
              initial={{ opacity: 0, scale: 0.8, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ type: 'spring', bounce: 0.3, duration: 0.5 }}
            >
              <span className="sr">The agent: </span>{now.asks}
            </motion.p>
            <motion.div
              className="answers" style={{ originX: 1, originY: 1 }}
              initial={{ opacity: 0, scale: 0.8, y: 16 }} animate={{ opacity: 1, scale: 1, y: 0 }}
              transition={{ type: 'spring', bounce: 0.3, duration: 0.5, delay: 0.35 }}
            >
              <img src={icon} width="36" height="36" alt="AskOga:" />
              <div><h3>{now.verdict}</h3><p>{now.why}</p></div>
            </motion.div>
          </motion.div>
        </AnimatePresence>
      </div>
      {createPortal(
        <Fallback picture={picture}>
          <Suspense fallback={picture}>{near ? <Oga refusals={clicks} running={inView} /> : picture}</Suspense>
        </Fallback>,
        stage,
      )}
    </MotionConfig>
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
