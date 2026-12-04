import { z } from 'zod';

// The Content Security Policy forbids 'unsafe-eval'. Without this, Zod probes `new Function` when a schema is
// built, which the browser reports as a violation. Import this before anything that defines a schema.
z.config({ jitless: true });
