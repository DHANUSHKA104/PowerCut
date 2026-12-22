import { openCheckoutDb } from './db.mjs';
import { executeCheckoutAtomic, executeCheckoutStepwise } from './processor.mjs';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = 'true';
      } else {
        args[key] = next;
        i += 1;
      }
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
const dbPath = args.db;
if (!dbPath) {
  console.error('Missing required --db <path>');
  process.exit(2);
}

const mode = args.mode ?? 'atomic';
const faultAfter = args['fault-after'] ?? '';
const params = {
  orderId: args['order-id'] ?? `ord-${Date.now()}`,
  idempotencyKey: args['idempotency-key'] ?? 'idem-default',
  userId: args.user ?? 'user-1',
  sku: args.sku ?? 'sku-widget',
  qty: Number.parseInt(args.qty ?? '1', 10)
};

const db = openCheckoutDb(dbPath);

const onBoundary = async (step) => {
  console.log(`BOUNDARY:${step}`);
  if (faultAfter && step === faultAfter) {
    console.log(`AWAITING_FAULT_KILL:${step}`);
    // Pause briefly so the parent PowerCut process can pull the plug via SIGKILL.
    await new Promise((resolve) => setTimeout(resolve, 4000));
  }
};

try {
  const runner = mode === 'stepwise' ? executeCheckoutStepwise : executeCheckoutAtomic;
  const result = await runner(db, params, onBoundary);
  console.log(`RESULT:${JSON.stringify(result)}`);
} catch (error) {
  console.error(`WORKER_ERROR:${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
} finally {
  db.close();
}
