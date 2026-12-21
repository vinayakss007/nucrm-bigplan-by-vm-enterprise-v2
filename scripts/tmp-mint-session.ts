import { createToken, hashToken } from '../lib/auth/session';
async function main() {
  const token = await createToken(process.argv[2]!);
  console.log(JSON.stringify({ token, tokenHash: await hashToken(token) }));
}
main().catch(e => { console.error(e); process.exit(1); });
