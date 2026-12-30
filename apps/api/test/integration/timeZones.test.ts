import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

/**
 * A date column must be the same day wherever the server runs. Changing process.env.TZ inside a Jest test has no
 * effect, so every zone gets a real process of its own.
 */
const inZone = async (zone: string) => {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', path.join(__dirname, '../helpers/readDate.ts')],
    { cwd: path.join(__dirname, '../..'), env: { ...process.env, TZ: zone } },
  );
  return JSON.parse(stdout) as { offset: number; day: string };
};

describe('time zones', () => {
  it.each([
    ['UTC', 0],
    ['Asia/Kolkata', -330],
    ['America/New_York', 300],
    ['Pacific/Auckland', -780],
  ])('31 December is 31 December in %s', async (zone, offset) => {
    // the offset proves that the zone really is in effect
    expect(await inZone(zone)).toEqual({ offset, day: '2026-12-31' });
  });
});
