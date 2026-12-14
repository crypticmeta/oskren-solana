import "dotenv/config";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import bs58 from "bs58";
import nacl from "tweetnacl";

process.env.DB_SCHEMA = `durable_accounts_test_${process.pid}`;
const { migrate, pool, table } = await import("../src/server/db");
const {
  createInitialState,
  getSession,
  lockedState,
  readState,
  revokeCredential,
} = await import("../src/server/session");
const { walletChallenge, verifyWallet } = await import("../src/server/wallet");
const origin = "http://localhost:3000";
const request = (cookie?: string) =>
  new Request(`${origin}/api/state`, {
    headers: cookie ? { cookie } : {},
  });
const cookie = (session: { setCookie?: string }) =>
  session.setCookie!.split(";")[0];
async function verify(
  session: { id: string; credentialId: string },
  keys: nacl.SignKeyPair,
) {
  const address = bs58.encode(keys.publicKey);
  const challenge = await walletChallenge(session.id, { address }, origin);
  return verifyWallet(
    session.id,
    {
      address,
      signature: Buffer.from(
        nacl.sign.detached(
          new TextEncoder().encode(challenge.challengeText),
          keys.secretKey,
        ),
      ).toString("base64"),
    },
    session.credentialId,
  );
}

describe.skipIf(!process.env.DATABASE_URL)(
  "durable wallet accounts and browser credentials",
  () => {
    beforeAll(async () => {
      await migrate();
    });
    beforeEach(async () => {
      await pool.query(`TRUNCATE ${table("sessions")} CASCADE`);
    });
    afterAll(async () => {
      await pool.query(`DROP SCHEMA "${process.env.DB_SCHEMA}" CASCADE`);
      await pool.end();
    });

    it("keeps account state accessible after the former seven-day expiry", async () => {
      const first = await getSession(request());
      await pool.query(
        `UPDATE ${table("sessions")} SET expires_at=now()-interval '1 year' WHERE id=$1`,
        [first.id],
      );
      await lockedState(first.id, async (state) => {
        state.activity.push({
          id: "persisted",
          at: new Date().toISOString(),
          type: "test",
          message: "History remains",
        });
      });
      const resumed = await getSession(request(cookie(first)));
      expect(resumed.id).toBe(first.id);
      expect((await readState(first.id)).activity.at(-1)?.id).toBe("persisted");
      expect(first.setCookie).toContain("Max-Age=34560000");
    });

    it("recovers one wallet's canonical account on another device without merging balances or losing history", async () => {
      const keys = nacl.sign.keyPair();
      const first = await getSession(request());
      await verify(first, keys);
      await lockedState(first.id, async (state) => {
        state.activity.push({
          id: "saved-history",
          at: new Date().toISOString(),
          type: "test",
          message: "Persistent history",
        });
        state.portfolio = createInitialState(first.id).portfolio;
        state.portfolio!.reserved["usd-coin"] = "123456";
      });
      const snapshot = (await readState(first.id)).portfolio;
      const next = await getSession(request());
      const restored = await verify(next, keys);
      expect(restored.ownerId).toBe(first.id);
      expect(restored.portfolio).toEqual(snapshot);
      expect(
        restored.activity.some((event) => event.id === "saved-history"),
      ).toBe(true);
      expect((await getSession(request(cookie(next)))).id).toBe(first.id);
      expect((await getSession(request(cookie(first)))).id).toBe(first.id);
      expect((await readState(next.id)).portfolio).not.toEqual(snapshot);
    });

    it("switches only the current device while old account state stays owned by the original wallet", async () => {
      const first = await getSession(request());
      const a = nacl.sign.keyPair(),
        b = nacl.sign.keyPair();
      await verify(first, a);
      const sameWalletDevice = await getSession(request());
      await verify(sameWalletDevice, a);
      const secondWallet = await verify(first, b);
      expect(secondWallet.ownerId).not.toBe(first.id);
      expect((await getSession(request(cookie(first)))).id).toBe(
        secondWallet.ownerId,
      );
      expect((await getSession(request(cookie(sameWalletDevice)))).id).toBe(
        first.id,
      );
      expect((await readState(first.id)).walletAddress).toBe(
        bs58.encode(a.publicKey),
      );
    });

    it("revokes browser access without deleting durable data and allows fresh ownership recovery", async () => {
      const first = await getSession(request());
      const keys = nacl.sign.keyPair();
      await verify(first, keys);
      await revokeCredential(first.id, first.credentialId);
      const signedOut = await getSession(request(cookie(first)));
      expect(signedOut.id).not.toBe(first.id);
      expect((await readState(first.id)).walletAddress).toBe(
        bs58.encode(keys.publicKey),
      );
      expect((await verify(signedOut, keys)).ownerId).toBe(first.id);
    });

    it("rotates a remembered credential once across concurrent requests while allowing in-flight requests to complete", async () => {
      const first = await getSession(request());
      await pool.query(
        `UPDATE ${table("browser_credentials")} SET rotated_at=now()-interval '31 days' WHERE id=$1`,
        [first.credentialId],
      );
      const resumed = await Promise.all(
        Array.from({ length: 4 }, () => getSession(request(cookie(first)))),
      );
      expect(resumed.every((value) => value.id === first.id)).toBe(true);
      const rotated = resumed.filter((value) => value.setCookie);
      expect(rotated).toHaveLength(1);
      expect((await getSession(request(cookie(rotated[0])))).id).toBe(first.id);
      await pool.query(
        `UPDATE ${table("browser_credentials")} SET previous_valid_until=now()-interval '1 second' WHERE id=$1`,
        [first.credentialId],
      );
      expect((await getSession(request(cookie(first)))).id).not.toBe(first.id);
    });

    it("migrates expired legacy data for wallet recovery without reviving its expired credential", async () => {
      const keys = nacl.sign.keyPair();
      const token = "a".repeat(64);
      const state = createInitialState("legacy-expired");
      state.walletAddress = bs58.encode(keys.publicKey);
      await pool.query(
        `INSERT INTO ${table("sessions")}(id,token_hash,state,expires_at,credentials_migrated)
      VALUES ($1,$2,$3,now()-interval '1 day',false)`,
        [
          state.ownerId,
          createHash("sha256").update(token).digest("hex"),
          JSON.stringify(state),
        ],
      );
      await migrate();
      await migrate();
      const unauthenticated = await getSession(
        request(`exit_engine_session=${token}`),
      );
      expect(unauthenticated.id).not.toBe(state.ownerId);
      expect((await verify(unauthenticated, keys)).ownerId).toBe(state.ownerId);
    });

    it("quarantines duplicate legacy wallet accounts instead of merging reservations or choosing one", async () => {
      const keys = nacl.sign.keyPair();
      const address = bs58.encode(keys.publicKey);
      for (const id of ["legacy-a", "legacy-b"]) {
        const state = createInitialState(id);
        state.walletAddress = address;
        await pool.query(
          `INSERT INTO ${table("sessions")}(id,token_hash,state) VALUES ($1,$2,$3)`,
          [id, id, JSON.stringify(state)],
        );
      }
      await migrate();
      const next = await getSession(request());
      await expect(verify(next, keys)).rejects.toMatchObject({ status: 409 });
      expect((await readState("legacy-a")).walletAddress).toBe(address);
      expect((await readState("legacy-b")).walletAddress).toBe(address);
    });
  },
);
