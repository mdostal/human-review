// Site motion, from the dostal-tools motion kit (assets/motion-kit.js): the theme spreads from the
// theme button (dark-mode wipe), the "Shipped" check draws itself once when it scrolls into view, and
// sections that start below the fold rise into place once. The hero mark's tick draws in CSS.
// Every effect has a still end state; none runs under prefers-reduced-motion or <html data-motion="reduce">.
// Without this script the page shows the same end state.
import { themeWipe, checkmark, drawCheck, whenVisible, reducedMotion } from './motion-kit.js';

const KEY = 'human-review-theme', root = document.documentElement, order = ['auto', 'light', 'dark'];
const mode = () => root.getAttribute('data-theme') || 'auto';
document.querySelectorAll('[data-theme-btn]').forEach((btn) => {
  const label = (m) => { const l = btn.querySelector('.lbl'); if (l) l.textContent = `Theme: ${m}`; btn.setAttribute('aria-label', `Colour theme: ${m}. Change theme`); };
  label(mode());
  btn.addEventListener('click', (event) => {
    const next = order[(order.indexOf(mode()) + 1) % order.length];
    // apply changes the theme synchronously: the wipe snapshots the page before and after it.
    themeWipe(() => (next === 'auto' ? root.removeAttribute('data-theme') : root.setAttribute('data-theme', next)), { from: event });
    try { next === 'auto' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, next); } catch {}
    label(next);
    document.dispatchEvent(new CustomEvent('hr-theme', { detail: next }));
  });
});

const still = reducedMotion();

// A step that passed: the "Shipped" tick draws once, when it is on screen.
document.querySelectorAll('[data-check]').forEach((slot) => {
  const mark = checkmark();
  mark.setAttribute('width', '16'); mark.setAttribute('height', '16'); mark.style.verticalAlign = '-3px';
  slot.replaceWith(mark);
  if (still) drawCheck(mark);
  else whenVisible(mark, () => drawCheck(mark), { threshold: 0.6 });
});

// Scroll reveal: only what starts below the fold, so nothing on the first screen ever blinks out.
if (!still) {
  const below = [...document.querySelectorAll('[data-reveal]')].filter((el) => el.getBoundingClientRect().top > innerHeight);
  below.forEach((el) => el.classList.add('rv-wait'));
  below.forEach((el) => whenVisible(el, () => el.classList.replace('rv-wait', 'rv-in'), { threshold: 0.1 }));
  // Anything still waiting when the page is printed shows at once.
  addEventListener('beforeprint', () => below.forEach((el) => el.classList.remove('rv-wait')));
}
