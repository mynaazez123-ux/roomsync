// Added for CI: proves firestore.rules is accepted (parsed + compiled) by the Firestore emulator and that it is really enforcing.
// Needs the emulator (npm run test:emulator). Not run outside it.
import test, { before, after } from 'node:test';
import { assertFails } from '@firebase/rules-unit-testing';
import { doc, getDoc } from 'firebase/firestore';
import { newEnv, anon } from './helpers.mjs';

let env;
before(async () => { env = await newEnv(); }); // throws if the emulator rejects the rules (syntax / compile error)
after(async () => { await env.cleanup(); });

test('RULES-LOAD rules compile and load in the emulator; an unauthenticated read is denied by them', async () => {
  await assertFails(getDoc(doc(anon(env), 'households/anything')));
});
