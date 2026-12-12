// node --test tests/web/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, restore, emptyMap, summary } from "../../web/redact.js";

test("hides structured personal data and restores it", () => {
  const map = emptyMap();
  const input = "Sou a [[Maria Souza]], email maria.souza@example.com, CPF 529.982.247-25, tel (11) 98765-4321, cartão 4111 1111 1111 1111, IP 192.168.0.10, CEP 01310-100, CNPJ 11.222.333/0001-81.";
  const { text, hidden } = redact(input, map);
  for (const secret of ["Maria Souza", "maria.souza@example.com", "529.982.247-25", "98765-4321", "4111 1111 1111 1111", "192.168.0.10", "01310-100", "11.222.333/0001-81"])
    assert.ok(!text.includes(secret), secret);
  assert.equal(text, "Sou a [PRIVATE_1], email [EMAIL_1], CPF [CPF_1], tel [PHONE_1], cartão [CARD_1], IP [IP_1], CEP [CEP_1], CNPJ [CNPJ_1].");
  assert.equal(hidden.length, 8);
  assert.equal(restore(text, map), input.replace("[[Maria Souza]]", "Maria Souza"));
});

test("reuses placeholders across turns of the same chat", () => {
  const map = emptyMap();
  redact("write to ana@example.com", map);
  const { text } = redact("again ana@example.com and bob@example.com", map);
  assert.equal(text, "again [EMAIL_1] and [EMAIL_2]");
  assert.equal(restore("Hi [EMAIL_2], cc [EMAIL_1] [EMAIL_9]", map), "Hi bob@example.com, cc ana@example.com [EMAIL_9]");
});

test("validates unformatted numbers to avoid false positives", () => {
  assert.equal(redact("CPF 52998224725").text, "CPF [CPF_1]");
  assert.equal(redact("order 12345678901 and 1500 2000 and year 2024").text, "order [PHONE_1] and 1500 2000 and year 2024");
  assert.equal(redact("card 4111111111111112").text.includes("[CARD"), false);
  assert.equal(redact("version 1.2.3.4.5 costs 3.50").text, "version 1.2.3.4.5 costs 3.50");
  assert.equal(redact("Call +1 415 555 0134").text, "Call [PHONE_1]");
});

test("summarizes hidden items", () => {
  assert.equal(summary(["EMAIL", "EMAIL", "CPF"]), "2 emails, 1 CPF");
});
