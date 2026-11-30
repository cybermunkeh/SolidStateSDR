import { useEffect, useRef } from 'react';

export function useAnimationLoop(callback: (time: number) => void): void {
  const callbackRef = useRef(callback);

  useEffect(() => {
    callbackRef.current = callback;
  }, [callback]);

  useEffect(() => {
    let rafId = 0;

    const loop = (time: number): void => {
      callbackRef.current(time);
      rafId = window.requestAnimationFrame(loop);
    };

    rafId = window.requestAnimationFrame(loop);

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, []);
}
