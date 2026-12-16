const viewportJobs = new WeakMap();

// Image and chart placeholders share one observer for their conversation.
export function watchNearConversation(element, ready) {
  const root = element?.closest('main .thread-scroll-container');
  const Observer = element?.ownerDocument.defaultView?.IntersectionObserver;
  if (!root || !Observer) return;

  let queue = viewportJobs.get(root);
  if (!queue) {
    const jobs = new Map();
    const observer = new Observer(entries => {
      for (const entry of entries) {
        if (entry.isIntersecting) jobs.get(entry.target)?.(true);
      }
    }, { root, rootMargin: '480px 0px' });
    queue = { jobs, observer };
    viewportJobs.set(root, queue);
  }

  const { jobs, observer } = queue;
  function finish(run) {
    if (jobs.get(element) !== finish) return;
    jobs.delete(element);
    observer.unobserve(element);
    if (!jobs.size) {
      observer.disconnect();
      viewportJobs.delete(root);
    }
    if (run) ready();
  }

  jobs.set(element, finish);
  observer.observe(element);
  return () => finish(false);
}
