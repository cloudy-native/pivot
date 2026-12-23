import { expect, test } from "bun:test";
import { keyBytes } from "../src/data/push";

test("the server's key becomes the bytes a browser wants", () => {
  const key = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
  const bytes = keyBytes(key);
  expect([bytes.length, bytes[0]]).toEqual([65, 4]);
  expect(Buffer.from(bytes).toString("base64url")).toBe(key);
});
