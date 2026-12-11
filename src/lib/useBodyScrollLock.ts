import { useEffect } from 'react';

let lockCount = 0;
let savedScrollY = 0;

function lockBodyScroll() {
  if (typeof document === 'undefined') return;
  if (lockCount === 0) {
    savedScrollY = window.scrollY || window.pageYOffset || 0;
    const html = document.documentElement;
    const body = document.body;
    html.classList.add('ios-viewport-lock');
    body.classList.add('ios-viewport-lock');
    body.style.position = 'fixed';
    body.style.top = `-${savedScrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';
  }
  lockCount += 1;
}

function unlockBodyScroll() {
  if (typeof document === 'undefined') return;
  lockCount = Math.max(0, lockCount - 1);
  if (lockCount === 0) {
    const html = document.documentElement;
    const body = document.body;
    html.classList.remove('ios-viewport-lock');
    body.classList.remove('ios-viewport-lock');
    body.style.position = '';
    body.style.top = '';
    body.style.left = '';
    body.style.right = '';
    body.style.width = '';
    if (savedScrollY > 0) {
      window.scrollTo(0, savedScrollY);
    }
    savedScrollY = 0;
  }
}

/**
 * Ref-counted body scroll lock designed for iOS Safari / Chrome WebKit.
 * Prevents background document rubber-banding and fixed header/modal drift
 * when a full-screen chat room or modal sheet is open.
 */
export function useBodyScrollLock(locked: boolean): void {
  useEffect(() => {
    if (!locked) return;
    lockBodyScroll();
    return () => {
      unlockBodyScroll();
    };
  }, [locked]);
}
