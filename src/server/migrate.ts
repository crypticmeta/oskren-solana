import { migrate, pool } from "./db";
async function main() {
  try {
    await migrate();
    console.log("Exit engine database schema ready.");
  } finally {
    await pool.end();
  }
}
main().catch(() => {
  console.error(
    "Database migration failed. Check DATABASE_URL and database availability.",
  );
  process.exitCode = 1;
});
