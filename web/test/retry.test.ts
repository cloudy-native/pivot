import { expect, test } from "bun:test";
import { retrying } from "../src/data/retry";

const failing = (times: number) => {
  const read = async () => {
    read.calls++;
    if (read.calls <= times) throw new Error(`no ${read.calls}`);
    return "read";
  };
  read.calls = 0;
  return read;
};

test("a failed read is tried again, but not for ever", async () => {
  const twice = failing(2);
  expect(await retrying(twice, () => true, [1, 1, 1])).toBe("read");
  expect(twice.calls).toBe(3);
  const always = failing(99);
  expect(retrying(always, () => true, [1, 1])).rejects.toThrow("no 3");
  await Bun.sleep(20);
  expect(always.calls).toBe(3);
});

test("a read that a newer one replaced isn't tried again", async () => {
  const read = failing(99);
  expect(retrying(read, () => false, [1, 1])).rejects.toThrow("no 1");
  await Bun.sleep(20);
  expect(read.calls).toBe(1);
});
