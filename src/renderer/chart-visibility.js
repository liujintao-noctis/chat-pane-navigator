const scrollViewport = 'main .thread-scroll-container';

export function createNearViewportChart(React, Placeholder, Chart) {
  return function NearViewportChart(props) {
    const pending = React.useRef(null);
    const [ready, setReady] = React.useState(false);

    React.useLayoutEffect(() => {
      if (ready) return;
      const target = pending.current;
      const root = target?.closest(scrollViewport);
      const Observer = target?.ownerDocument.defaultView?.IntersectionObserver;
      if (!root || !Observer) {
        setReady(true);
        return;
      }

      const observer = new Observer(([entry]) => {
        if (entry.isIntersecting) {
          observer.disconnect();
          setReady(true);
        }
      }, { root, rootMargin: '480px 0px' });
      observer.observe(target);
      return () => observer.disconnect();
    }, [ready]);

    // The widget builds its box with React hooks. Mount it as a child so
    // replacing the placeholder keeps this component's hook order stable.
    return ready ? React.createElement(Chart, props) : React.createElement(Placeholder, { chartProps: props, pending });
  };
}
