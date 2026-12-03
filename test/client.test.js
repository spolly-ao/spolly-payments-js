import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, test } from "node:test";

import {
  constructEvent,
  DEFAULT_BASE_URL,
  ErrorCodes,
  IDEMPOTENCY_KEY_HEADER,
  isPaid,
  newIdempotencyKey,
  parseJSON,
  sign,
  SpollyConnectionError,
  SpollyError,
  SpollyInvalidResponseError,
  SpollyPayments,
  VERSION,
  PaymentMethods,
  Renewals,
  Settlements,
  ACCOUNT_HEADER,
  DocumentTypes,
  AccountStatuses,
} from "../src/index.js";

const SESSAO = `{"id":"cs_test_4f8Gk2LmQ9rT1vXz7bN3cH6sW0pY5aDe","object":"checkout_session","mode":"test","status":"complete",
"url":"https://checkout.payments.spolly.ao/cs_test_4f8Gk2LmQ9rT1vXz7bN3cH6sW0pY5aDe","amount":{"amount":1500000,"currency":"AOA"},
"description":"Vestido de capulana","line_items":[{"description":"Vestido","unit_amount":1500000,"quantity":1}],"payment_methods":["mcx","card"],
"success_url":"https://kiala.ao/obrigado","cancel_url":null,"metadata":{"order_id":"1042"},"customer":{"email":"","name":"","phone":"","tax_id":""},
"expires_at":"2026-11-30T10:15:00Z","created_at":"2026-11-29T10:15:00Z","completed_at":"2026-11-29T10:17:12Z",
"payment":{"id":"pay_9Hq2Lm4Rt8Vx1Zb6Nc3Kd0","status":"succeeded","method":"mcx"}}`;
const ESTORNO = `{"id":"re_7Tq3Mn5Wx9Yz2Ab4Cd6Ef8","object":"refund","payment_id":"pay_9Hq2Lm4Rt8Vx1Zb6Nc3Kd0",
"amount":{"amount":500000,"currency":"AOA"},"status":"pending","reason":"Devolução parcial","created_at":"2026-12-02T09:00:00Z"}`;
const CONTA = `{"merchant_id":"mer_01JA9SALUTO000000","nome_comercial":"Saluto","modo":"test"}`;
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// Um servidor HTTP a sério, que responde pela função `responder` de cada teste
// e grava os pedidos.
let servidor;
let base;
let pedidos = [];
let responder = () => [200, {}, CONTA];

before(async () => {
  servidor = createServer((req, res) => {
    const partes = [];
    req.on("data", (p) => partes.push(p));
    req.on("end", () => {
      const p = { metodo: req.method, caminho: req.url, cab: req.headers, corpo: Buffer.concat(partes).toString("utf8") };
      pedidos.push(p);
      const [estado, cab, corpo] = responder(pedidos.length, p);
      res.writeHead(estado, { "content-type": "application/json", ...cab });
      res.end(corpo);
    });
  });
  await new Promise((r) => servidor.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${servidor.address().port}/`;
});
after(() => servidor.close());

const esperas = [];
const cliente = (opcoes = {}) => {
  pedidos = [];
  esperas.length = 0;
  return new SpollyPayments("sk_test_abc", {
    baseURL: base,
    _dormir: async (ms) => {
      esperas.push(ms);
    },
    _aleatorio: () => 0.999999,
    ...opcoes,
  });
};

test("criar uma sessão manda o pedido certo, com a chave gerada e o dinheiro sem passar por number", async () => {
  responder = () => [201, {}, SESSAO];
  const c = cliente({ userAgent: "loja/1.4" });
  const s = await c.createCheckoutSession({
    amount: 1500000n,
    currency: "AOA",
    description: "Vestido de capulana",
    line_items: [{ description: "Vestido", unit_amount: "1500000", quantity: 1 }],
    payment_methods: ["mcx", "card"],
    metadata: { order_id: "1042" },
  });
  assert.equal(s.id, "cs_test_4f8Gk2LmQ9rT1vXz7bN3cH6sW0pY5aDe");
  assert.equal(s.amount.amount, 1500000n);
  assert.equal(s.line_items[0].unit_amount, 1500000n);
  assert.equal(s.line_items[0].quantity, 1);
  assert.ok(isPaid(s));
  const p = pedidos[0];
  assert.equal(p.metodo, "POST");
  assert.equal(p.caminho, "/v1/checkout/sessions");
  assert.equal(p.cab.authorization, "Bearer sk_test_abc");
  assert.equal(p.cab["content-type"], "application/json");
  assert.equal(p.cab["user-agent"], `loja/1.4 spolly-payments-js/${VERSION}`);
  assert.match(p.cab["idempotency-key"], UUID4);
  assert.equal(
    p.corpo,
    `{"amount":1500000,"currency":"AOA","description":"Vestido de capulana","line_items":[{"description":"Vestido","unit_amount":1500000,"quantity":1}],"payment_methods":["mcx","card"],"metadata":{"order_id":"1042"}}`,
  );
});

test("a comissão da plataforma viaja em bigint, e as recusas têm o seu código", async () => {
  responder = () => [201, {}, SESSAO.replace('"payment":{', '"application":"app_7Kq2Lm4Rt8Vx1Zb6Nc3Kd0","platform_fee":{"platform":"mer_38IAs7qmknSwC1F9XYtR1b","amount":150000},"payment":{')];
  const c = cliente();
  const s = await c.createCheckoutSession({
    amount: 1500000n,
    currency: "AOA",
    description: "Duas noites",
    platform_fee: { platform: "mer_38IAs7qmknSwC1F9XYtR1b", amount: 150000n },
  });
  assert.deepEqual(s.platform_fee, { platform: "mer_38IAs7qmknSwC1F9XYtR1b", amount: 150000n });
  assert.equal(s.application, "app_7Kq2Lm4Rt8Vx1Zb6Nc3Kd0");
  assert.equal(
    pedidos[0].corpo,
    `{"amount":1500000,"currency":"AOA","description":"Duas noites","platform_fee":{"platform":"mer_38IAs7qmknSwC1F9XYtR1b","amount":150000}}`,
  );
  for (const [estado, codigo] of [
    [403, ErrorCodes.PLATFORM_NOT_AUTHORIZED],
    [422, ErrorCodes.PLATFORM_FEE_ABOVE_MAXIMUM],
    [422, ErrorCodes.PLATFORM_FEE_INVALID],
  ]) {
    responder = () => [estado, {}, JSON.stringify({ erro: codigo, mensagem: "recusada" })];
    await assert.rejects(
      c.createCheckoutSession({ amount: 1500000n, currency: "AOA", description: "x", platform_fee: { platform: "mer_x", amount: 1n } }),
      (e) => e instanceof SpollyError && e.status === estado && e.code === codigo,
    );
  }
  assert.equal(ErrorCodes.PLATFORM_NOT_AUTHORIZED, "plataforma_nao_autorizada");
  assert.equal(ErrorCodes.PLATFORM_FEE_ABOVE_MAXIMUM, "comissao_acima_do_maximo");
  assert.equal(ErrorCodes.PLATFORM_FEE_INVALID, "comissao_invalida");
});

test("o primeiro ciclo de uma subscrição viaja em bigint, nos dois sentidos", async () => {
  responder = () => [201, {}, SESSAO.replace('"payment":{', '"subscription":{"id":null,"interval":"month","cycles":null,"cycle":null,"first_cycle_amount":250000},"payment":{')];
  const c = cliente();
  const s = await c.createCheckoutSession({
    amount: 500000n,
    currency: "AOA",
    description: "Plano mensal",
    kind: "subscription",
    subscription: { interval: "month", first_cycle_amount: 250000n },
  });
  assert.equal(s.subscription.first_cycle_amount, 250000n);
  assert.equal(
    pedidos[0].corpo,
    `{"amount":500000,"currency":"AOA","description":"Plano mensal","kind":"subscription","subscription":{"interval":"month","first_cycle_amount":250000}}`,
  );
  // Na subscrição, é dinheiro com a moeda, e o valor lá dentro é bigint.
  const sub = parseJSON(`{"amount":{"amount":500000,"currency":"AOA"},"first_cycle_amount":{"amount":250000,"currency":"AOA"}}`);
  assert.deepEqual(sub.first_cycle_amount, { amount: 250000n, currency: "AOA" });
});

test("o dinheiro grande viaja inteiro, nos dois sentidos", async () => {
  responder = () => [201, {}, SESSAO.replace('"amount":1500000', '"amount":90071992547409930')];
  const c = cliente();
  const s = await c.createCheckoutSession({ amount: 90071992547409930n, currency: "AOA", description: "x" });
  assert.equal(s.amount.amount, 90071992547409930n);
  assert.equal(pedidos[0].corpo, `{"amount":90071992547409930,"currency":"AOA","description":"x"}`);
  await assert.rejects(c.createCheckoutSession({ amount: 1.5, currency: "AOA" }), /amount tem de ser um inteiro/);
  await assert.rejects(c.createCheckoutSession({ amount: "15,00", currency: "AOA" }), TypeError);
  await assert.rejects(c.createRefund({ payment_id: "pay_1", amount: null }), TypeError);
  assert.equal(pedidos.length, 1, "um valor errado não chega à API");
  // Sem amount (estornar o que resta), o campo não viaja.
  responder = () => [201, {}, ESTORNO];
  await c.createRefund({ payment_id: "pay_1", amount: undefined });
  assert.equal(pedidos[1].corpo, `{"payment_id":"pay_1"}`);
});

test("as retentativas usam a mesma chave e o mesmo corpo, e respeitam o Retry-After", async () => {
  responder = (n) => {
    if (n === 1) return [503, { "retry-after": "3" }, `{"erro":"indisponivel","mensagem":"Tenta de novo."}`];
    if (n === 2) return [500, {}, `{"erro":"erro_interno","mensagem":"x"}`];
    return [201, { "idempotent-replayed": "true" }, ESTORNO];
  };
  const c = cliente();
  const r = await c.createRefund({ payment_id: "pay_1", amount: 500000, reason: "Devolução parcial" }, { idempotencyKey: "pedido-1042-estorno-1" });
  assert.equal(r.status, "pending");
  assert.equal(r.amount.amount, 500000n);
  assert.equal(pedidos.length, 3);
  for (const p of pedidos) {
    assert.equal(p.cab["idempotency-key"], "pedido-1042-estorno-1");
    assert.equal(p.corpo, `{"payment_id":"pay_1","amount":500000,"reason":"Devolução parcial"}`);
  }
  // 3 s do Retry-After; depois 1 s exponencial (metade fixa, e a outra pelo aleatório).
  assert.deepEqual(esperas, [3000, 999]);
});

test("a chave gerada é a mesma nas tentativas, e outra na chamada seguinte", async () => {
  responder = (n) => (n < 3 ? [502, {}, "<html>proxy</html>"] : [201, {}, SESSAO]);
  const c = cliente();
  await c.createCheckoutSession({ amount: 100, currency: "AOA", description: "x" });
  assert.equal(pedidos.length, 3);
  assert.equal(new Set(pedidos.map((p) => p.cab["idempotency-key"])).size, 1);
  await c.createCheckoutSession({ amount: 100, currency: "AOA", description: "x" });
  assert.notEqual(pedidos[3].cab["idempotency-key"], pedidos[0].cab["idempotency-key"]);
});

test("esgotar as retentativas devolve o último erro", async () => {
  responder = () => [503, {}, `{"erro":"indisponivel","mensagem":"Não foi possível validar a chave."}`];
  const c = cliente();
  await assert.rejects(c.getCheckoutSession("cs_test_1"), (e) => e instanceof SpollyError && e.status === 503 && e.code === ErrorCodes.UNAVAILABLE && e.idempotencyKey === "");
  assert.equal(pedidos.length, 3);
  assert.deepEqual(esperas, [499, 999]);
  assert.equal(pedidos[0].metodo, "GET");
  assert.equal(pedidos[0].cab["idempotency-key"], undefined);
  assert.equal(pedidos[0].cab["content-type"], undefined);
  assert.equal(pedidos[0].corpo, "");
});

test("os 4xx não se repetem, e trazem os campos", async () => {
  responder = () => [422, {}, `{"erro":"dados_invalidos","mensagem":"Há campos por corrigir.","campos":{"currency":"Falta a moeda.","amount":"Falta o valor."}}`];
  const c = cliente();
  const e = await c.createCheckoutSession({}).catch((e) => e);
  assert.equal(pedidos.length, 1);
  assert.ok(e instanceof SpollyError);
  assert.equal(e.code, ErrorCodes.INVALID_DATA);
  assert.equal(e.userMessage, "Há campos por corrigir.");
  assert.equal(e.fields.currency, "Falta a moeda.");
  assert.match(e.idempotencyKey, UUID4);
  assert.equal(e.message, "spolly: 422 dados_invalidos: Há campos por corrigir.; amount: Falta o valor.; currency: Falta a moeda.");
  assert.equal(e.hint, "");
  assert.equal(e.docUrl, "");
});

test("a dica e o doc_url da API ficam no erro e no texto dele", async () => {
  responder = () => [400, {}, `{"erro":"idempotencia_em_falta","mensagem":"Falta a chave.","dica":"Acrescenta o cabeçalho Idempotency-Key.","doc_url":"https://payments.spolly.ao/docs/erros#idempotencia_em_falta"}`];
  const e = await cliente().createCheckoutSession({}).catch((e) => e);
  assert.equal(e.hint, "Acrescenta o cabeçalho Idempotency-Key.");
  assert.equal(e.docUrl, "https://payments.spolly.ao/docs/erros#idempotencia_em_falta");
  assert.equal(
    e.message,
    "spolly: 400 idempotencia_em_falta: Falta a chave. Dica: Acrescenta o cabeçalho Idempotency-Key. (https://payments.spolly.ao/docs/erros#idempotencia_em_falta)",
  );
  responder = () => [404, {}, `{"erro":"sessao_nao_existe","mensagem":"Não existe.","dica":7,"doc_url":"https://payments.spolly.ao/docs/erros#sessao_nao_existe"}`];
  const so = await cliente().getCheckoutSession("cs_1").catch((e) => e);
  assert.equal(so.hint, "");
  assert.equal(so.message, "spolly: 404 sessao_nao_existe: Não existe. (https://payments.spolly.ao/docs/erros#sessao_nao_existe)");
});

test("um erro ilegível não vira outra coisa", async () => {
  responder = () => [404, {}, "x".repeat(300)];
  const c = cliente({ maxRetries: -1 });
  let e = await c.getRefund("re_1").catch((e) => e);
  assert.equal(e.status, 404);
  assert.equal(e.code, ErrorCodes.UNREADABLE_ERROR);
  assert.ok(e.userMessage.includes(`${"x".repeat(200)}...`));
  assert.deepEqual(e.fields, {});
  responder = () => [403, {}, `{"mensagem":"sem código"}`];
  e = await c.getAccount().catch((e) => e);
  assert.equal(e.code, ErrorCodes.UNREADABLE_ERROR);
  assert.ok(e.userMessage.endsWith(`"{\\"mensagem\\":\\"sem código\\"}"`));
  responder = () => [409, {}, `{"erro":"pagamento_ja_estornado"}`];
  e = await c.createRefund({ payment_id: "pay_1" }).catch((e) => e);
  assert.equal(e.code, ErrorCodes.PAYMENT_ALREADY_REFUNDED);
  assert.equal(e.userMessage, "");
});

test("uma resposta ilegível nunca é um objeto vazio", async () => {
  const c = cliente();
  for (const corpo of ["{}", "não é json", `{"id":"pay_1","object":"payment"}`, "[]", "null"]) {
    responder = () => [200, {}, corpo];
    for (const chamada of [() => c.getCheckoutSession("cs_test_1"), () => c.getRefund("re_1"), () => c.getAccount()]) {
      await assert.rejects(chamada(), SpollyInvalidResponseError);
    }
  }
  responder = () => [200, {}, `{"merchant_id":"mer_1","nome_comercial":"Kiala","modo":"producao"}`];
  await assert.rejects(c.getAccount(), SpollyInvalidResponseError);
  responder = () => [200, {}, `{"merchant_id":7,"modo":"test"}`];
  await assert.rejects(c.getAccount(), SpollyInvalidResponseError);
});

test("as operações", async () => {
  responder = (_, p) => {
    if (p.caminho === "/v1/conta") return [200, {}, CONTA];
    if (p.caminho.startsWith("/v1/refunds/")) return [200, {}, ESTORNO];
    return [200, {}, SESSAO];
  };
  const c = cliente();
  const a = await c.getAccount();
  assert.equal(a.nome_comercial, "Saluto");
  assert.equal(a.modo, "test");
  const r = await c.getRefund("re_7Tq3Mn5Wx9Yz2Ab4Cd6Ef8");
  assert.equal(r.payment_id, "pay_9Hq2Lm4Rt8Vx1Zb6Nc3Kd0");
  await c.getCheckoutSession("cs_test_a/b?c");
  assert.equal(pedidos[2].caminho, "/v1/checkout/sessions/cs_test_a%2Fb%3Fc");
});

test("sem chave não se chama nada", async () => {
  await assert.rejects(new SpollyPayments().getAccount(), /falta a chave secreta/);
  await assert.rejects(new SpollyPayments("").getAccount(), TypeError);
});

test("a falha de rede repete com o mesmo corpo, e no fim é SpollyConnectionError", async () => {
  const corpos = [];
  const chaves = [];
  let n = 0;
  const falso = async (url, init) => {
    corpos.push(init.body);
    chaves.push(init.headers[IDEMPOTENCY_KEY_HEADER]);
    n++;
    if (n === 1) throw new TypeError("fetch failed");
    return new Response(SESSAO, { status: 201 });
  };
  const c = cliente({ fetch: falso, baseURL: undefined });
  await c.createCheckoutSession({ amount: 100, currency: "AOA", description: "x" });
  assert.equal(corpos.length, 2);
  assert.equal(corpos[0], corpos[1]);
  assert.equal(chaves[0], chaves[1]);
  assert.deepEqual(esperas, [499]);

  const sempreFalha = async (url) => {
    assert.ok(url.startsWith(DEFAULT_BASE_URL));
    throw new TypeError("fetch failed", { cause: new Error("ECONNREFUSED") });
  };
  const e = await cliente({ fetch: sempreFalha, baseURL: undefined, maxRetries: 0 })
    .getAccount()
    .catch((e) => e);
  assert.ok(e instanceof SpollyConnectionError);
  assert.match(e.message, /GET \/v1\/conta: fetch failed/);
  assert.ok(e.cause instanceof TypeError);
});

test("o tempo limite de cada tentativa", async () => {
  // Um servidor que nunca responde.
  const mudo = createServer(() => {});
  await new Promise((r) => mudo.listen(0, "127.0.0.1", r));
  const c = new SpollyPayments("sk_test_1", { baseURL: `http://127.0.0.1:${mudo.address().port}`, timeoutMs: 50, maxRetries: 1, _dormir: async () => {} });
  const inicio = Date.now();
  const e = await c.getAccount().catch((e) => e);
  mudo.closeAllConnections();
  mudo.close();
  assert.ok(e instanceof SpollyConnectionError, String(e));
  assert.equal(e.cause.name, "TimeoutError");
  assert.ok(Date.now() - inicio < 5000);
});

test("o signal de quem chama manda sobre as retentativas", async () => {
  responder = () => [503, {}, `{"erro":"indisponivel","mensagem":"x"}`];
  // Cancelado durante a espera: a espera de verdade, sem _dormir.
  const ctl = new AbortController();
  pedidos = [];
  const c = new SpollyPayments("sk_test_1", { baseURL: base, _aleatorio: () => 0 });
  const prometida = c.getAccount({ signal: ctl.signal });
  setTimeout(() => ctl.abort(new Error("desisti")), 100);
  await assert.rejects(prometida, /desisti/);
  assert.equal(pedidos.length, 1);

  // Cancelado antes de começar: nem chega à API.
  pedidos = [];
  await assert.rejects(c.getAccount({ signal: AbortSignal.abort(new Error("já cancelado")) }), /já cancelado/);
  assert.equal(pedidos.length, 0);

  // Com signal e sem cancelar, a espera de verdade acaba e tenta outra vez.
  responder = (n) => (n === 1 ? [429, { "retry-after": "0" }, `{"erro":"limite","mensagem":"x"}`] : [200, {}, CONTA]);
  pedidos = [];
  const a = await c.getAccount({ signal: new AbortController().signal });
  assert.equal(a.merchant_id, "mer_01JA9SALUTO000000");
  assert.equal(pedidos.length, 2);

  // E sem signal nenhum, a espera de verdade também.
  responder = (n) => (n === 1 ? [429, { "retry-after": "lixo" }, `{"erro":"limite","mensagem":"x"}`] : [200, {}, CONTA]);
  pedidos = [];
  const lento = new SpollyPayments("sk_test_1", { baseURL: base, timeoutMs: 0, maxRetries: 1.5, _aleatorio: () => 0 });
  await lento.getAccount();
  assert.equal(pedidos.length, 2);
});

test("o Retry-After não se espera inteiro acima de 30 segundos, e as esperas não passam o máximo", async () => {
  responder = (n) => (n === 1 ? [503, { "retry-after": "3600" }, `{"erro":"indisponivel","mensagem":"x"}`] : [200, {}, CONTA]);
  const c = cliente();
  await c.getAccount();
  assert.deepEqual(esperas, [30000]);
  responder = () => [500, {}, `{"erro":"erro_interno","mensagem":"x"}`];
  const muitas = cliente({ maxRetries: 6 });
  await assert.rejects(muitas.getAccount(), SpollyError);
  assert.deepEqual(esperas, [499, 999, 1999, 3999, 7999, 7999]);
});

test("as peças soltas", () => {
  assert.match(newIdempotencyKey(), UUID4);
  assert.equal(isPaid(null), false);
  assert.equal(isPaid({ status: "open", payment: null }), false);
  assert.equal(isPaid({ status: "complete", payment: { status: "failed" } }), false);
  assert.equal(isPaid({ status: "complete" }), false);
  const e = new SpollyError({ status: 500, code: "erro_interno", message: "x" });
  assert.deepEqual(e.fields, {});
  assert.equal(e.idempotencyKey, "");
  assert.deepEqual(parseJSON(`{"amount":{"amount":12,"currency":"AOA"},"quantity":3,"unit_amount":"7"}`), {
    amount: { amount: 12n, currency: "AOA" },
    quantity: 3,
    unit_amount: "7",
  });
});

test("o webhook lê o dinheiro em bigint, como o cliente", () => {
  const corpo = `{"id":"evt_1","type":"payment.succeeded","created_at":"2026-10-16T10:00:00Z","mode":"test","merchant_id":"mer_1","api_version":"2026-10-16","data":{"object":{"id":"pay_1","amount":{"amount":1500000,"currency":"AOA"},"fee":{"amount":37500,"currency":"AOA"}}}}`;
  const e = constructEvent(corpo, sign(corpo, "whsec_1"), "whsec_1");
  assert.equal(e.data.object.amount.amount, 1500000n);
  assert.equal(e.data.object.fee.amount, 37500n);
});

test("cancelado entre a resposta e a espera: não espera, nem tenta outra vez", async () => {
  const ctl = new AbortController();
  let n = 0;
  const falso = async () => {
    n++;
    ctl.abort(new Error("cancelado a meio"));
    return new Response(`{"erro":"indisponivel","mensagem":"x"}`, { status: 503 });
  };
  const c = new SpollyPayments("sk_test_1", { fetch: falso });
  await assert.rejects(c.getAccount({ signal: ctl.signal }), /cancelado a meio/);
  assert.equal(n, 1);
});

const SUBSCRICAO = `{"id":"sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0","object":"subscription","status":"active","amount":{"amount":500000,"currency":"AOA"},
"interval":"month","cycles":null,"cycle":2,"current_period_start":"2026-11-29T10:15:00Z","current_period_end":"2026-12-29T10:15:00Z",
"method":"mcx","renewal":"notice","cancel_at_period_end":true,"checkout_session_id":"cs_test_1","customer":{"email":"","name":"","phone":"","tax_id":""},"metadata":{}}`;

test("as subscrições", async () => {
  responder = (_, p) =>
    p.caminho.endsWith("/portal")
      ? [201, {}, `{"object":"subscription_portal","subscription":"sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0","url":"https://checkout.payments.spolly.ao/subscricao/l_abc","expires_at":"2026-12-02T09:00:00Z"}`]
      : [200, {}, SUBSCRICAO];
  const c = cliente();
  const s = await c.getSubscription("sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0");
  assert.equal(s.status, "active");
  assert.equal(s.amount.amount, 500000n);
  assert.equal(s.cycles, null);
  assert.equal(s.renewal, Renewals.NOTICE);
  assert.equal(Renewals.AUTOMATIC, "automatic");
  assert.equal(Settlements.MERCHANT_ACCOUNT, "merchant_account");
  assert.equal(Settlements.BALANCE, "balance");
  assert.ok(Object.isFrozen(Settlements));
  assert.equal(ErrorCodes.PAID_TO_MERCHANT_ACCOUNT, "pago_na_conta_do_comerciante");
  assert.equal(PaymentMethods.BANK_TRANSFER, "bank_transfer");
  assert.equal(PaymentMethods.DIRECT_DEBIT, "direct_debit");
  assert.equal(PaymentMethods.PAYPAY, "paypay");
  assert.equal(PaymentMethods.KWIK, "kwik");
  await c.cancelSubscription("sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0");
  await c.cancelSubscription("sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0", { at_period_end: false }, { idempotencyKey: "cancelar-1" });
  const l = await c.createSubscriptionPortalLink("sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0");
  assert.equal(l.url, "https://checkout.payments.spolly.ao/subscricao/l_abc");
  assert.deepEqual(
    pedidos.map((p) => [p.metodo, p.caminho, p.corpo]),
    [
      ["GET", "/v1/subscriptions/sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0", ""],
      ["POST", "/v1/subscriptions/sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0/cancel", "{}"],
      ["POST", "/v1/subscriptions/sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0/cancel", `{"at_period_end":false}`],
      ["POST", "/v1/subscriptions/sub_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0/portal", ""],
    ],
  );
  assert.equal(pedidos[2].cab["idempotency-key"], "cancelar-1");
  assert.match(pedidos[3].cab["idempotency-key"], UUID4);
  assert.equal(pedidos[3].cab["content-type"], undefined);

  responder = () => [409, {}, `{"erro":"subscricao_terminada","mensagem":"Já terminou."}`];
  await assert.rejects(c.createSubscriptionPortalLink("sub_1"), (e) => e.code === ErrorCodes.SUBSCRIPTION_ENDED);
  responder = () => [404, {}, `{"erro":"subscricao_nao_existe","mensagem":"Não há."}`];
  await assert.rejects(c.getSubscription("sub_1"), (e) => e.code === ErrorCodes.SUBSCRIPTION_NOT_FOUND);
  responder = () => [201, {}, `{"object":"subscription_portal","url":""}`];
  await assert.rejects(c.createSubscriptionPortalLink("sub_1"), SpollyInvalidResponseError);
  responder = () => [201, {}, `{"object":"outra","url":"x"}`];
  await assert.rejects(c.createSubscriptionPortalLink("sub_1"), SpollyInvalidResponseError);
  responder = () => [201, {}, `{"object":"subscription_portal"}`];
  await assert.rejects(c.createSubscriptionPortalLink("sub_1"), SpollyInvalidResponseError);
});

// As contas ligadas: uma plataforma cria e gere pela API os vendedores que vendem por ela.

const CONTA_LIGADA = `{"id":"mer_01JA9VENDEDOR000","object":"account","mode":"test","name":"Kizomba Eventos","legal_name":"Joana Manuel","tax_id":"",
"email":"joana@kizomba.ao","phone":"+244923456789","reference":"vendedor_481","metadata":{"plano":"pro"},
"verification":{"status":"pending","reason":"","missing":["identity_document","bank_account"]},"bank_account":null,"documents":[],
"charges_enabled":true,"payouts_enabled":false,"status":"active","closed_at":null,"closed_reason":"","created_at":"2026-11-29T08:55:00Z"}`;
const CONTA_FECHADA = CONTA_LIGADA.replace('"charges_enabled":true', '"charges_enabled":false').replace(
  '"status":"active","closed_at":null,"closed_reason":""',
  '"status":"closed","closed_at":"2026-12-03T16:00:00Z","closed_reason":"Afiliado recusado: conta falsa."',
);
const DOCUMENTO = `{"id":"doc_01JA9BI","object":"account_document","type":"identity_document","file_name":"bi.pdf","content_type":"application/pdf","size":182340,"created_at":"2026-11-29T08:58:00Z"}`;
const SALDO = `{"object":"balance","account":"mer_01JA9VENDEDOR000","available":[{"amount":-90071992547409930,"currency":"AOA"}],"pending":[{"amount":250000,"currency":"AOA"}],"reserved":[]}`;
const SAQUE = `{"id":"po_01JA9P","object":"payout","amount":{"amount":2500000,"currency":"AOA"},"status":"pending","created_at":"2026-11-30T10:15:00Z","metadata":{"pedido_na_plataforma":"saq_9921"}}`;
const VENDEDOR = "mer_01JA9VENDEDOR000";

// Lê o multipart que o servidor de ensaio recebeu, com o mesmo leitor do fetch.
const lerFormulario = (p) => new Response(p.corpo, { headers: { "content-type": p.cab["content-type"] } }).formData();

test("criar, listar, ler e alterar contas ligadas", async () => {
  responder = (_, p) => {
    if (p.metodo === "GET" && p.caminho.startsWith("/v1/accounts?")) return [200, {}, `{"object":"list","data":[${CONTA_LIGADA}],"has_more":true}`];
    if (p.caminho === "/v1/accounts" && p.metodo === "GET") return [200, {}, `{"object":"list","data":[],"has_more":false}`];
    return [p.metodo === "POST" ? 201 : 200, {}, CONTA_LIGADA];
  };
  const c = cliente();
  const criada = await c.createAccount(
    { name: "Kizomba Eventos", legal_name: "Joana Manuel", reference: "vendedor_481", metadata: { plano: "pro" } },
    { idempotencyKey: "vendedor-481" },
  );
  assert.equal(criada.id, VENDEDOR);
  assert.equal(criada.verification.status, "pending");
  assert.equal(criada.bank_account, null);
  const pagina = await c.listAccounts({ limit: 10, starting_after: "mer_01JA9ANTERIOR00", reference: undefined });
  assert.equal(pagina.has_more, true);
  assert.equal(pagina.data[0].reference, "vendedor_481");
  await c.listAccounts({ reference: "vendedor 481&x", limit: null });
  const vazia = await c.listAccounts();
  assert.deepEqual(vazia, { object: "list", data: [], has_more: false });
  await c.getConnectedAccount(VENDEDOR);
  await c.updateAccount("mer_a/b", { metadata: {} });
  await c.setAccountBankAccount(VENDEDOR, { iban: "AO06004000010123456789012", holder: "Joana Manuel", proof_document: "doc_01JA9IBAN" });
  assert.deepEqual(
    pedidos.map((p) => [p.metodo, p.caminho, p.corpo]),
    [
      ["POST", "/v1/accounts", `{"name":"Kizomba Eventos","legal_name":"Joana Manuel","reference":"vendedor_481","metadata":{"plano":"pro"}}`],
      ["GET", "/v1/accounts?limit=10&starting_after=mer_01JA9ANTERIOR00", ""],
      ["GET", "/v1/accounts?reference=vendedor+481%26x", ""],
      ["GET", "/v1/accounts", ""],
      ["GET", `/v1/accounts/${VENDEDOR}`, ""],
      ["PATCH", "/v1/accounts/mer_a%2Fb", `{"metadata":{}}`],
      ["PUT", `/v1/accounts/${VENDEDOR}/bank_account`, `{"iban":"AO06004000010123456789012","holder":"Joana Manuel","proof_document":"doc_01JA9IBAN"}`],
    ],
  );
  assert.equal(pedidos[0].cab["idempotency-key"], "vendedor-481");
  // Só os POST levam a chave; o PATCH e o PUT levam JSON e mais nada.
  for (const p of pedidos.slice(1)) assert.equal(p.cab["idempotency-key"], undefined);
  assert.equal(pedidos[5].cab["content-type"], "application/json");
  assert.equal(pedidos[6].cab["content-type"], "application/json");
  for (const p of pedidos) assert.equal(p.cab["spolly-account"], undefined);
});

test("uma lista ou uma conta que não se lê nunca é vazia", async () => {
  const c = cliente();
  for (const corpo of [
    `{"object":"list","data":[{"id":"mer_1","object":"payment"}],"has_more":false}`,
    `{"object":"list","data":[]}`,
    `{"object":"list","data":{},"has_more":false}`,
    `{"data":[],"has_more":false}`,
    "null",
  ]) {
    responder = () => [200, {}, corpo];
    await assert.rejects(c.listAccounts(), SpollyInvalidResponseError);
    await assert.rejects(c.listAccountPayouts(VENDEDOR), SpollyInvalidResponseError);
  }
  for (const corpo of [`{"id":"acct_1","object":"account"}`, `{"id":"mer_1","object":"merchant"}`, "{}"]) {
    responder = () => [200, {}, corpo];
    await assert.rejects(c.getConnectedAccount(VENDEDOR), SpollyInvalidResponseError);
  }
});

test("os documentos vão em multipart, com a chave de idempotência, a mesma nas retentativas", async () => {
  responder = (n) => (n === 1 ? [503, {}, `{"erro":"indisponivel","mensagem":"x"}`] : [201, {}, DOCUMENTO]);
  const c = cliente();
  const bytes = new TextEncoder().encode("%PDF-1.7 bilhete");
  const d = await c.uploadAccountDocument(VENDEDOR, { type: DocumentTypes.IDENTITY_DOCUMENT, file: new Blob([bytes]), filename: "bi.pdf" });
  assert.equal(d.id, "doc_01JA9BI");
  assert.equal(d.size, 182340);
  assert.equal(pedidos.length, 2);
  assert.equal(pedidos[0].cab["idempotency-key"], pedidos[1].cab["idempotency-key"]);
  assert.match(pedidos[0].cab["idempotency-key"], UUID4);
  for (const p of pedidos) {
    assert.equal(p.metodo, "POST");
    assert.equal(p.caminho, `/v1/accounts/${VENDEDOR}/documents`);
    assert.match(p.cab["content-type"], /^multipart\/form-data; boundary=/);
    const f = await lerFormulario(p);
    assert.equal(f.get("type"), "identity_document");
    assert.equal(f.get("file").name, "bi.pdf");
    assert.equal(await f.get("file").text(), "%PDF-1.7 bilhete");
  }

  // O nome: o dado, o do File, ou "documento"; e os bytes à solta também servem.
  responder = () => [201, {}, DOCUMENTO];
  pedidos = [];
  await c.uploadAccountDocument(VENDEDOR, { type: "bank_account_proof", file: new File([bytes], "iban.png") }, { idempotencyKey: "iban-1" });
  await c.uploadAccountDocument(VENDEDOR, { type: "bank_account_proof", file: Buffer.from(bytes) });
  await c.uploadAccountDocument(VENDEDOR, { type: "bank_account_proof", file: bytes.buffer });
  await c.uploadAccountDocument(VENDEDOR, { type: "bank_account_proof", file: new File([bytes], "") });
  const nomes = [];
  for (const p of pedidos) nomes.push((await lerFormulario(p)).get("file").name);
  assert.deepEqual(nomes, ["iban.png", "documento", "documento", "documento"]);
  assert.equal(pedidos[0].cab["idempotency-key"], "iban-1");

  // Um ficheiro ou um tipo que falta não chega à API.
  pedidos = [];
  await assert.rejects(c.uploadAccountDocument(VENDEDOR, { type: "identity_document", file: "bi.pdf" }), /o file tem de ser/);
  await assert.rejects(c.uploadAccountDocument(VENDEDOR, { file: bytes }), /falta o type/);
  await assert.rejects(c.uploadAccountDocument(VENDEDOR, { type: "", file: bytes }), TypeError);
  await assert.rejects(c.uploadAccountDocument(VENDEDOR), TypeError);
  assert.equal(pedidos.length, 0);

  responder = () => [201, {}, `{"id":"doc_1","object":"account"}`];
  await assert.rejects(c.uploadAccountDocument(VENDEDOR, { type: "identity_document", file: bytes }), SpollyInvalidResponseError);
  responder = () => [409, {}, `{"erro":"documentos_demais","mensagem":"Já chega."}`];
  await assert.rejects(c.uploadAccountDocument(VENDEDOR, { type: "identity_document", file: bytes }), (e) => e.code === ErrorCodes.TOO_MANY_DOCUMENTS);
  assert.equal(DocumentTypes.BANK_ACCOUNT_PROOF, "bank_account_proof");
  assert.ok(Object.isFrozen(DocumentTypes));
});

test("o saldo de uma conta ligada vem em bigint, e pode ser negativo", async () => {
  responder = () => [200, {}, SALDO];
  const c = cliente();
  const s = await c.getAccountBalance(VENDEDOR);
  assert.equal(pedidos[0].caminho, `/v1/accounts/${VENDEDOR}/balance`);
  assert.deepEqual(s.available, [{ amount: -90071992547409930n, currency: "AOA" }]);
  assert.equal(s.pending[0].amount, 250000n);
  assert.deepEqual(s.reserved, []);
  for (const corpo of [
    SALDO.replace('"object":"balance"', '"object":"saldo"'),
    SALDO.replace('"account":"mer_01JA9VENDEDOR000"', '"account":7'),
    SALDO.replace(',"reserved":[]', ""),
    SALDO.replace('"amount":250000', '"amount":"250000"'),
    SALDO.replace('"available":[', '"available":[null,'),
  ]) {
    responder = () => [200, {}, corpo];
    await assert.rejects(c.getAccountBalance(VENDEDOR), SpollyInvalidResponseError);
  }
});

test("fechar uma conta ligada, que não reabre, e as razões por que não fecha", async () => {
  responder = () => [200, {}, CONTA_FECHADA];
  // Pela cópia com a conta: a rota do fecho, como as outras /v1/accounts, nunca leva o cabeçalho.
  const c = cliente().withAccount("mer_01JA9OUTRA00000");
  const fechada = await c.closeAccount(VENDEDOR, { reason: "Afiliado recusado: conta falsa." }, { idempotencyKey: "fechar-vendedor_481" });
  assert.equal(fechada.status, AccountStatuses.CLOSED);
  assert.equal(fechada.closed_at, "2026-12-03T16:00:00Z");
  assert.equal(fechada.closed_reason, "Afiliado recusado: conta falsa.");
  assert.equal(fechada.charges_enabled, false);
  // Fechar outra vez devolve a conta.
  assert.equal((await c.closeAccount("mer_a/b")).status, "closed");
  assert.deepEqual(
    pedidos.map((p) => [p.metodo, p.caminho, p.corpo]),
    [
      ["POST", `/v1/accounts/${VENDEDOR}/close`, `{"reason":"Afiliado recusado: conta falsa."}`],
      ["POST", "/v1/accounts/mer_a%2Fb/close", "{}"],
    ],
  );
  assert.equal(pedidos[0].cab["idempotency-key"], "fechar-vendedor_481");
  assert.match(pedidos[1].cab["idempotency-key"], UUID4);
  for (const p of pedidos) assert.equal(p.cab["spolly-account"], undefined);
  assert.equal(AccountStatuses.ACTIVE, "active");

  for (const [estado, codigo, nome] of [
    [409, "conta_com_saldo", "ACCOUNT_HAS_BALANCE"],
    [409, "conta_com_saques_em_curso", "ACCOUNT_HAS_PAYOUTS_IN_PROGRESS"],
    [409, "conta_com_comissoes_por_libertar", "ACCOUNT_HAS_PENDING_COMMISSIONS"],
    [409, "conta_com_pagamentos_em_curso", "ACCOUNT_HAS_PAYMENTS_IN_PROGRESS"],
    [404, "conta_nao_existe", "ACCOUNT_NOT_FOUND"],
  ]) {
    assert.equal(ErrorCodes[nome], codigo);
    responder = () => [estado, {}, JSON.stringify({ erro: codigo, mensagem: "recusado" })];
    await assert.rejects(c.closeAccount(VENDEDOR), (e) => e instanceof SpollyError && e.status === estado && e.code === codigo);
  }
  // Uma conta fechada recusa as escritas.
  assert.equal(ErrorCodes.ACCOUNT_CLOSED, "conta_fechada");
  responder = () => [409, {}, `{"erro":"conta_fechada","mensagem":"A conta ligada está fechada."}`];
  await assert.rejects(c.updateAccount(VENDEDOR, { name: "x" }), (e) => e.status === 409 && e.code === ErrorCodes.ACCOUNT_CLOSED);
  // O antifraude da criação, em produção.
  assert.equal(ErrorCodes.DISPOSABLE_EMAIL, "email_descartavel");
  responder = () => [422, {}, `{"erro":"email_descartavel","mensagem":"Email descartável."}`];
  await assert.rejects(c.createAccount({ name: "x", email: "x@mailinator.com" }), (e) => e.status === 422 && e.code === ErrorCodes.DISPOSABLE_EMAIL);
  assert.equal(ErrorCodes.CONNECTED_ACCOUNTS_LIMIT, "limite_de_contas_ligadas");
  responder = () => [429, {}, `{"erro":"limite_de_contas_ligadas","mensagem":"Contas demais na última hora."}`];
  await assert.rejects(c.createAccount({ name: "x" }), (e) => e.status === 429 && e.code === ErrorCodes.CONNECTED_ACCOUNTS_LIMIT);

  // Uma resposta que não é uma conta nunca vira uma conta fechada.
  for (const corpo of ["{}", "null", `{"id":"mer_1","object":"merchant","status":"closed"}`]) {
    responder = () => [200, {}, corpo];
    await assert.rejects(c.closeAccount(VENDEDOR), SpollyInvalidResponseError);
  }
});

test("os saques de uma conta ligada", async () => {
  responder = (_, p) => {
    if (p.metodo === "POST") return [201, {}, SAQUE];
    if (p.caminho.endsWith("/payouts")) return [200, {}, `{"object":"list","data":[${SAQUE}],"has_more":false}`];
    return [200, {}, SAQUE.replace('"status":"pending"', '"status":"paid","paid_at":"2026-11-30T12:00:00Z"')];
  };
  const c = cliente();
  const po = await c.createAccountPayout(VENDEDOR, { amount: 2500000n, currency: "AOA", metadata: { pedido_na_plataforma: "saq_9921" } });
  assert.equal(po.status, "pending");
  assert.equal(po.amount.amount, 2500000n);
  assert.equal(po.metadata.pedido_na_plataforma, "saq_9921");
  const l = await c.listAccountPayouts(VENDEDOR);
  assert.equal(l.data[0].id, "po_01JA9P");
  const pago = await c.getAccountPayout(VENDEDOR, "po_01JA9P/x");
  assert.equal(pago.status, "paid");
  assert.deepEqual(
    pedidos.map((p) => [p.metodo, p.caminho, p.corpo]),
    [
      ["POST", `/v1/accounts/${VENDEDOR}/payouts`, `{"amount":2500000,"currency":"AOA","metadata":{"pedido_na_plataforma":"saq_9921"}}`],
      ["GET", `/v1/accounts/${VENDEDOR}/payouts`, ""],
      ["GET", `/v1/accounts/${VENDEDOR}/payouts/po_01JA9P%2Fx`, ""],
    ],
  );
  assert.match(pedidos[0].cab["idempotency-key"], UUID4);
  // O valor de um saque é dinheiro como os outros: nunca com casas decimais.
  await assert.rejects(c.createAccountPayout(VENDEDOR, { amount: 25000.5 }), /amount tem de ser um inteiro/);
  assert.equal(pedidos.length, 3);
  for (const [estado, codigo, nome] of [
    [409, "saldo_insuficiente", "INSUFFICIENT_BALANCE"],
    [409, "saldo_negativo", "NEGATIVE_BALANCE"],
    [409, "conta_por_verificar", "ACCOUNT_NOT_VERIFIED"],
    [409, "conta_bancaria_por_verificar", "BANK_ACCOUNT_NOT_VERIFIED"],
    [403, "saque_recusado", "PAYOUT_REFUSED"],
    [403, "contas_ligadas_nao_habilitadas", "CONNECTED_ACCOUNTS_NOT_ENABLED"],
    [400, "spolly_account_nao_serve_aqui", "ACCOUNT_HEADER_NOT_ALLOWED"],
    [403, "conta_de_outro_modo", "ACCOUNT_OTHER_MODE"],
    [404, "conta_nao_existe", "ACCOUNT_NOT_FOUND"],
    [404, "saque_nao_existe", "PAYOUT_NOT_FOUND"],
    [409, "referencia_repetida", "REFERENCE_TAKEN"],
    [409, "verificacao_nao_deixa", "VERIFICATION_LOCKED"],
  ]) {
    assert.equal(ErrorCodes[nome], codigo);
    responder = () => [estado, {}, JSON.stringify({ erro: codigo, mensagem: "recusado" })];
    await assert.rejects(c.createAccountPayout(VENDEDOR, { amount: 500000 }), (e) => e instanceof SpollyError && e.status === estado && e.code === codigo);
  }
});

test("withAccount age em nome da conta ligada, e nunca nas rotas /v1/accounts", async () => {
  responder = (_, p) => {
    if (p.caminho === "/v1/conta") return [200, {}, CONTA.replace("mer_01JA9SALUTO000000", VENDEDOR)];
    if (p.caminho.startsWith("/v1/refunds")) return [201, {}, ESTORNO];
    if (p.caminho.startsWith("/v1/subscriptions")) return [200, {}, SUBSCRICAO];
    if (p.caminho.endsWith("/balance")) return [200, {}, SALDO];
    if (p.caminho.startsWith("/v1/accounts?")) return [200, {}, `{"object":"list","data":[],"has_more":false}`];
    if (p.caminho.startsWith("/v1/accounts")) return [200, {}, CONTA_LIGADA];
    return [201, {}, SESSAO];
  };
  const plataforma = cliente({ userAgent: "bilheteira/2.0" });
  assert.equal(plataforma.account, null);
  const vendedor = plataforma.withAccount(VENDEDOR);
  assert.equal(vendedor.account, VENDEDOR);
  assert.notEqual(vendedor, plataforma);
  assert.equal((await vendedor.getAccount()).merchant_id, VENDEDOR);
  await vendedor.createCheckoutSession({ amount: 1500000n, currency: "AOA", description: "Bilhete", platform_fee: { amount: 150000n } });
  await vendedor.getCheckoutSession("cs_test_1");
  await vendedor.createRefund({ payment_id: "pay_1" });
  await vendedor.getRefund("re_1");
  await vendedor.getSubscription("sub_1");
  await vendedor.cancelSubscription("sub_1");
  // As rotas da plataforma: a conta vai no caminho, e o cabeçalho não sai.
  await vendedor.getConnectedAccount(VENDEDOR);
  await vendedor.listAccounts({ limit: 1 });
  await vendedor.getAccountBalance(VENDEDOR);
  // O cliente da plataforma continua a ser da plataforma.
  await plataforma.getAccount();
  const cab = pedidos.map((p) => [p.caminho, p.cab["spolly-account"] ?? null]);
  assert.deepEqual(cab, [
    ["/v1/conta", VENDEDOR],
    ["/v1/checkout/sessions", VENDEDOR],
    ["/v1/checkout/sessions/cs_test_1", VENDEDOR],
    ["/v1/refunds", VENDEDOR],
    ["/v1/refunds/re_1", VENDEDOR],
    ["/v1/subscriptions/sub_1", VENDEDOR],
    ["/v1/subscriptions/sub_1/cancel", VENDEDOR],
    [`/v1/accounts/${VENDEDOR}`, null],
    ["/v1/accounts?limit=1", null],
    [`/v1/accounts/${VENDEDOR}/balance`, null],
    ["/v1/conta", null],
  ]);
  // A sessão em nome da conta pode deixar a plataforma da comissão de fora.
  assert.equal(pedidos[1].corpo, `{"amount":1500000,"currency":"AOA","description":"Bilhete","platform_fee":{"amount":150000}}`);
  // A mesma configuração: a chave, o endereço e o User-Agent.
  for (const p of pedidos) {
    assert.equal(p.cab.authorization, "Bearer sk_test_abc");
    assert.equal(p.cab["user-agent"], `bilheteira/2.0 spolly-payments-js/${VERSION}`);
  }
  assert.equal(ACCOUNT_HEADER, "Spolly-Account");
  // Uma conta de outra conta ligada: um cliente novo, a partir de qualquer um.
  assert.equal(vendedor.withAccount("mer_OUTRO0000000000").account, "mer_OUTRO0000000000");
  for (const errado of ["", "acct_1", "mer_", "mer_a/b", undefined, 7]) {
    assert.throws(() => plataforma.withAccount(errado), /a conta ligada tem de ser um identificador mer_/);
  }
});

test("o webhook de uma conta ligada traz a conta no envelope, e o saldo em bigint", () => {
  const corpo = `{"id":"evt_01JA9X8Y8D","type":"balance.available","created_at":"2026-11-30T10:15:00Z","mode":"live","merchant_id":"mer_01JA9BILHETEIRA","application":"app_01JA9BILHETES","account":"${VENDEDOR}","api_version":"2026-10-16","data":{"object":${SALDO}}}`;
  const e = constructEvent(corpo, sign(corpo, "whsec_1"), "whsec_1");
  assert.equal(e.account, VENDEDOR);
  assert.equal(e.merchant_id, "mer_01JA9BILHETEIRA");
  assert.equal(e.data.object.available[0].amount, -90071992547409930n);
});

const CUPAO = `{"id":"cpn_test_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0Ab","object":"coupon","mode":"test","code":"MENOS500","name":"",
"percent_off":null,"amount_off":{"amount":50000,"currency":"AOA"},"duration":"repeating","duration_cycles":3,"max_redemptions":null,
"times_redeemed":4,"expires_at":null,"active":true,"valid":true,"metadata":{},"created_at":"2026-11-29T08:55:00Z","updated_at":"2026-11-29T08:55:00Z"}`;

test("os cupões", async () => {
  responder = (_, p) =>
    p.metodo === "GET" && !p.caminho.startsWith("/v1/coupons/")
      ? [200, {}, `{"object":"list","data":[${CUPAO}],"has_more":false}`]
      : [p.metodo === "POST" ? 201 : 200, {}, CUPAO];
  const c = cliente();
  const cp = await c.createCoupon({ code: "menos500", amount_off: 50000n, currency: "AOA", duration: "repeating", duration_cycles: 3 }, { idempotencyKey: "cupao-1" });
  assert.equal(cp.amount_off.amount, 50000n);
  assert.equal(cp.percent_off, null);
  assert.equal(cp.times_redeemed, 4);
  const l = await c.listCoupons({ code: "menos500", limit: 5, starting_after: null });
  assert.equal(l.data[0].code, "MENOS500");
  await c.listCoupons();
  await c.getCoupon("cpn_test_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0Ab");
  await c.updateCoupon("cpn_test_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0Ab", { active: false, max_redemptions: null });
  await c.updateCoupon("cpn_1");
  assert.deepEqual(
    pedidos.map((p) => [p.metodo, p.caminho, p.corpo]),
    [
      ["POST", "/v1/coupons", `{"code":"menos500","amount_off":50000,"currency":"AOA","duration":"repeating","duration_cycles":3}`],
      ["GET", "/v1/coupons?limit=5&code=menos500", ""],
      ["GET", "/v1/coupons", ""],
      ["GET", "/v1/coupons/cpn_test_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0Ab", ""],
      ["PATCH", "/v1/coupons/cpn_test_8Kq2Lm4Rt8Vx1Zb6Nc3Kd0Ab", `{"active":false,"max_redemptions":null}`],
      ["PATCH", "/v1/coupons/cpn_1", "{}"],
    ],
  );
  assert.equal(pedidos[0].cab["idempotency-key"], "cupao-1");

  // Uma sessão com cupão, e as recusas.
  responder = () => [
    201,
    {},
    SESSAO.replace(
      `"payment":{`,
      `"allow_promotion_codes":false,"discount":{"coupon":{"id":"cpn_1","code":"MENOS500","name":"","percent_off":null,"amount_off":{"amount":50000,"currency":"AOA"},"duration":"once","duration_cycles":null},"amount":{"amount":50000,"currency":"AOA"}},"payment":{`,
    ),
  ];
  const s = await c.createCheckoutSession({ amount: 1500000n, currency: "AOA", description: "x", coupon: "menos500" });
  assert.equal(s.discount.amount.amount, 50000n);
  assert.equal(s.discount.coupon.amount_off.amount, 50000n);
  assert.equal(pedidos.at(-1).corpo, `{"amount":1500000,"currency":"AOA","description":"x","coupon":"menos500"}`);
  responder = () => [422, {}, `{"erro":"cupao_invalido","mensagem":"Este cupão expirou."}`];
  await assert.rejects(c.createCheckoutSession({ amount: 1500000n, currency: "AOA", description: "x", coupon: "VELHO" }), (e) => e.code === ErrorCodes.COUPON_INVALID);
  responder = () => [409, {}, `{"erro":"codigo_repetido","mensagem":"Já há."}`];
  await assert.rejects(c.createCoupon({ code: "X", duration: "once", percent_off: 10 }), (e) => e.code === ErrorCodes.COUPON_CODE_TAKEN);
  responder = () => [404, {}, `{"erro":"cupao_nao_existe","mensagem":"Não há."}`];
  await assert.rejects(c.getCoupon("cpn_1"), (e) => e.code === ErrorCodes.COUPON_NOT_FOUND);
  responder = () => [200, {}, `{"object":"list","data":[{"id":"x"}],"has_more":false}`];
  await assert.rejects(c.listCoupons(), SpollyInvalidResponseError);
  responder = () => [200, {}, `{"id":"cpn_1","object":"conta"}`];
  await assert.rejects(c.updateCoupon("cpn_1", { name: "x" }), SpollyInvalidResponseError);
});

const COMISSAO = (estado = "pending") => `{"id":"com_01JA9COMISSAO0000000000","object":"commission","account":"${VENDEDOR}",
"amount":{"amount":750000,"currency":"AOA"},"status":"${estado}","reference":"venda_8812","description":"10% da venda 8812",
"metadata":{},"created_at":"2026-11-29T10:15:00Z","released_at":null,"canceled_at":null,"cancellation_reason":""}`;
const RESUMO = `{"object":"commission_summary","available":{"amount":-750000,"currency":"AOA"},"debt":{"amount":750000,"currency":"AOA"},
"pending":{"amount":750000,"currency":"AOA"},"pending_count":1,"debt_limit":{"amount":2000000,"currency":"AOA"}}`;

test("as comissões a contas ligadas: declarar, listar, ler, cancelar, e o resumo da dívida em bigint", async () => {
  responder = (_, p) => {
    if (p.caminho.startsWith("/v1/commissions")) return [200, {}, `{"object":"list","data":[${COMISSAO()}],"has_more":false,"summary":${RESUMO}}`];
    if (p.caminho.endsWith("/cancel")) return [200, {}, COMISSAO("canceled")];
    if (p.metodo === "GET" && /\/commissions(\?|$)/.test(p.caminho)) return [200, {}, `{"object":"list","data":[${COMISSAO("released")}],"has_more":true}`];
    return [p.metodo === "POST" ? 201 : 200, {}, COMISSAO()];
  };
  // Pela cópia com a conta: as rotas das comissões nunca levam o cabeçalho.
  const c = cliente().withAccount("mer_01JA9OUTRA00000");
  const k = await c.createAccountCommission(VENDEDOR, { amount: 750000n, reference: "venda_8812", description: "10% da venda 8812" }, { idempotencyKey: "venda_8812" });
  assert.equal(k.status, "pending");
  assert.equal(k.amount.amount, 750000n);
  assert.equal((await c.getAccountCommission(VENDEDOR, "com_01JA9COMISSAO0000000000")).reference, "venda_8812");
  const pagina = await c.listAccountCommissions(VENDEDOR, { limit: 5, starting_after: "com_x", status: "released", account: "ignorada" });
  assert.equal(pagina.has_more, true);
  await c.listAccountCommissions(VENDEDOR);
  const todas = await c.listCommissions({ account: VENDEDOR, status: null });
  assert.equal(todas.summary.available.amount, -750000n);
  assert.equal(todas.summary.debt.amount, 750000n);
  assert.equal(todas.summary.debt_limit.amount, 2000000n);
  await c.listCommissions();
  assert.equal((await c.cancelAccountCommission(VENDEDOR, "com_a/b", { reason: "Devolvida." })).status, "canceled");
  await c.cancelAccountCommission(VENDEDOR, "com_01JA9COMISSAO0000000000");
  assert.deepEqual(
    pedidos.map((p) => [p.metodo, p.caminho, p.corpo]),
    [
      ["POST", `/v1/accounts/${VENDEDOR}/commissions`, `{"amount":750000,"reference":"venda_8812","description":"10% da venda 8812"}`],
      ["GET", `/v1/accounts/${VENDEDOR}/commissions/com_01JA9COMISSAO0000000000`, ""],
      ["GET", `/v1/accounts/${VENDEDOR}/commissions?limit=5&starting_after=com_x&status=released`, ""],
      ["GET", `/v1/accounts/${VENDEDOR}/commissions`, ""],
      ["GET", `/v1/commissions?account=${VENDEDOR}`, ""],
      ["GET", "/v1/commissions", ""],
      ["POST", `/v1/accounts/${VENDEDOR}/commissions/com_a%2Fb/cancel`, `{"reason":"Devolvida."}`],
      ["POST", `/v1/accounts/${VENDEDOR}/commissions/com_01JA9COMISSAO0000000000/cancel`, "{}"],
    ],
  );
  assert.equal(pedidos[0].cab["idempotency-key"], "venda_8812");
  assert.match(pedidos[7].cab["idempotency-key"], UUID4);
  for (const p of pedidos) assert.equal(p.cab["spolly-account"], undefined);
  await assert.rejects(c.createAccountCommission(VENDEDOR, { amount: 7500.5, reference: "v" }), /amount tem de ser um inteiro/);

  for (const [estado, codigo, nome] of [
    [403, "comissoes_nao_habilitadas", "COMMISSIONS_NOT_ENABLED"],
    [404, "comissao_nao_existe", "COMMISSION_NOT_FOUND"],
    [409, "teto_da_divida", "DEBT_LIMIT"],
    [409, "comissao_repetida", "COMMISSION_REPEATED"],
    [409, "comissao_ja_libertada", "COMMISSION_ALREADY_RELEASED"],
  ]) {
    assert.equal(ErrorCodes[nome], codigo);
    responder = () => [estado, {}, JSON.stringify({ erro: codigo, mensagem: "recusado" })];
    await assert.rejects(c.createAccountCommission(VENDEDOR, { amount: 100000, reference: "v" }), (e) => e instanceof SpollyError && e.status === estado && e.code === codigo);
  }
});

test("uma comissão, ou uma lista delas, que não se lê nunca é vazia", async () => {
  const c = cliente();
  for (const corpo of [
    "{}",
    "null",
    `{"id":"com_1","object":"payout","account":"${VENDEDOR}","amount":{"amount":1}}`,
    `{"id":"com_1","object":"commission","account":"acct_1","amount":{"amount":1}}`,
    `{"id":"com_1","object":"commission","account":"${VENDEDOR}","amount":{}}`,
  ]) {
    responder = () => [200, {}, corpo];
    await assert.rejects(c.getAccountCommission(VENDEDOR, "com_1"), SpollyInvalidResponseError);
    await assert.rejects(c.cancelAccountCommission(VENDEDOR, "com_1"), SpollyInvalidResponseError);
  }
  for (const corpo of [
    `{"object":"list","data":[{"id":"po_1","object":"payout"}],"has_more":false}`,
    `{"object":"list","data":[],"has_more":false}`,
    `{"object":"list","data":[],"has_more":false,"summary":{"object":"balance"}}`,
    `{"object":"list","data":[],"has_more":false,"summary":{"object":"commission_summary","available":{"amount":1},"debt":{"amount":1},"pending":{"amount":1}}}`,
  ]) {
    responder = () => [200, {}, corpo];
    await assert.rejects(c.listCommissions(), SpollyInvalidResponseError);
  }
  responder = () => [200, {}, `{"object":"list","data":[{"id":"po_1","object":"payout"}],"has_more":false}`];
  await assert.rejects(c.listAccountCommissions(VENDEDOR), SpollyInvalidResponseError);
});
