const viewportJobs = new WeakMap();
const conversation = 'main .thread-scroll-container';

// Image and chart placeholders share one observer for their conversation.
export function watchNearConversation(element, ready) {
  const root = element?.closest(conversation);
  const Observer = element?.ownerDocument.defaultView?.IntersectionObserver;
  if (!root || !Observer) return;

  let queue = viewportJobs.get(root);
  if (!queue) {
    const jobs = new Map();
    function deliver(entries, defer = false) {
      // A callback can replace another target's job during this same delivery.
      const readyJobs = [];
      for (const { isIntersecting, target } of entries) {
        if (isIntersecting && jobs.has(target)) readyJobs.push(jobs.get(target));
      }
      if (!readyJobs.length) return;
      const run = () => {
        for (const finish of readyJobs) finish(true);
      };
      if (defer) queueMicrotask(run);
      else run();
    }
    const observer = new Observer(entries => deliver(entries), { root, rootMargin: '480px 0px' });
    function unobserve(target) {
      observer.unobserve(target);
      // Drop queued entries for the removed registration and keep other jobs.
      deliver(observer.takeRecords(), true);
    }
    queue = { jobs, observer, unobserve };
    viewportJobs.set(root, queue);
  }

  const { jobs, observer, unobserve } = queue;
  function finish(run) {
    if (jobs.get(element) !== finish) return;
    jobs.delete(element);
    if (jobs.size) unobserve(element);
    else {
      observer.unobserve(element);
      observer.disconnect();
      viewportJobs.delete(root);
    }
    if (run && element.isConnected !== false && element.closest(conversation) === root) ready();
  }

  if (jobs.delete(element)) unobserve(element);
  jobs.set(element, finish);
  observer.observe(element);
  return () => finish(false);
}
