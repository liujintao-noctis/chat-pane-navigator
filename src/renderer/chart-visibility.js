import { watchNearConversation } from './viewport-work.js';

export function createNearViewportChart(React, Placeholder, Chart) {
  return function NearViewportChart(props) {
    const pending = React.useRef(null);
    const [ready, setReady] = React.useState(false);

    React.useLayoutEffect(() => {
      if (ready) return;
      const cancel = watchNearConversation(pending.current, () => setReady(true));
      if (cancel) return cancel;
      setReady(true);
    }, [ready]);

    // The widget builds its box with React hooks. Mount it as a child so
    // replacing the placeholder keeps this component's hook order stable.
    return ready ? React.createElement(Chart, props) : React.createElement(Placeholder, { chartProps: props, pending });
  };
}
