// Small load generator for the EKS autoscaling demo: hits the CPU-bound /work endpoint of a
// microservice for N seconds with C concurrent workers, and reports throughput + which pods
// served the requests (so HorizontalPodAutoscaler scaling and NLB balancing are visible).
// Usage: node backend/tools/eks_load.mjs <url> [seconds=75] [concurrency=30] [rounds=400000]
const url = (process.argv[2] || '').replace(/\/$/, '');
const seconds = Number(process.argv[3] || 75);
const concurrency = Number(process.argv[4] || 30);
const rounds = Number(process.argv[5] || 400000);
if (!url) {
  console.error('usage: node backend/tools/eks_load.mjs <url> [seconds] [concurrency] [rounds]');
  process.exit(2);
}

const deadline = Date.now() + seconds * 1000;
let ok = 0;
let errors = 0;
const pods = new Map();

async function worker() {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/work?rounds=${rounds}`);
      if (!res.ok) {
        errors += 1;
      } else {
        await res.json();
        ok += 1;
      }
      const pod = res.headers.get('x-neh-pod') || 'unknown';
      pods.set(pod, (pods.get(pod) || 0) + 1);
    } catch {
      errors += 1;
    }
  }
}

const started = Date.now();
await Promise.all(Array.from({ length: concurrency }, () => worker()));
const elapsed = (Date.now() - started) / 1000;
console.log(JSON.stringify({
  url, seconds: Number(elapsed.toFixed(1)), concurrency, rounds,
  requests: ok, errors, rps: Number((ok / elapsed).toFixed(1)),
  pods: Object.fromEntries(pods),
}, null, 2));
