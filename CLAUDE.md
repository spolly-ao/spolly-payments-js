# spolly-payments-js: instruções

O SDK em JavaScript do Spolly Payments. É o submódulo `sdk-js/` do super projeto
`spolly-payments`; as regras da raiz (`../CLAUDE.md`, `../.claude/rules/`) valem
aqui.

## Estado

O estado do trabalho vive no super projeto `spolly-payments`, que liga este repositório por submódulo. Este repositório é público: aqui não se fala em cartões, em clientes, nem em caminhos de máquinas.

| Ficheiro | O que é |
|---|---|
| `src/index.js` | O cliente: `SpollyPayments` com `createCheckoutSession`, `getCheckoutSession`, `createRefund`, `getRefund`, `getAccount`, `getSubscription`, `cancelSubscription`, `createSubscriptionPortalLink`; os cupões (`createCoupon`, `listCoupons`, `getCoupon`, `updateCoupon`); as contas ligadas (`createAccount`, `listAccounts`, `getConnectedAccount`, `updateAccount`, `closeAccount` (o fecho, que não reabre, com `status`, `closed_at` e `closed_reason` na conta), `uploadAccountDocument` em multipart com `FormData`, `setAccountBankAccount`, `getAccountBalance`, `createAccountPayout`, `listAccountPayouts`, `getAccountPayout`); as comissões a contas ligadas (`createAccountCommission`, `listAccountCommissions`, `getAccountCommission`, `cancelAccountCommission`, `listCommissions` com o resumo da dívida em `bigint`) e `withAccount("mer_...")`, um cliente que manda `Spolly-Account` em cada pedido menos nos de `/v1/accounts` e `/v1/commissions`; `Idempotency-Key` automática (a mesma nas retentativas), retentativas em rede, tempo esgotado, 429 e 5xx com `Retry-After`; `SpollyError` (com `hint` e `docUrl`, a `dica` e o `doc_url` que a API põe em cada erro de `/v1`, acrescentados à mensagem), `SpollyConnectionError`, `SpollyInvalidResponseError`, `ErrorCodes`, `DocumentTypes`, `AccountStatuses`; reexporta o `webhook.js` |
| `src/json.js` | O dinheiro em JSON: `amount`, `unit_amount`, `first_cycle_amount` e `amount_off` (também os do saldo, que podem ser negativos) leem-se para `bigint` a partir do texto (`JSON.parse` com a fonte) e escrevem-se com `JSON.rawJSON` |
| `src/webhook.js` | A verificação dos webhooks (`constructEvent`, `verifySignature`, `sign`, `WebhookVerificationError` com `code` um dos `Reasons`), com a mesma semântica do pacote `webhook` do SDK em Go |
| `src/index.d.ts`, `src/webhook.d.ts` | Os tipos, escritos à mão |
| `examples/checkout.js` | O percurso inteiro contra a API e o worker: criar uma sessão, pagar em modo teste e verificar o webhook |
| `examples/receber-webhooks.js` | Só o servidor que recebe e verifica |

Testes em `test/` (`node:test`, 100% de linhas, ramos e funções, e o mesmo em
Node 22). **Os nomes exportados são estáveis** (a documentação em
`payments.spolly.ao/docs` cita-os), e são os do SDK em Go em `camelCase`.

## Comandos

```bash
node --run test                                              # testes e cobertura (falha abaixo de 100%)
SPOLLY_WEBHOOK_SECRETS=whsec_... node examples/receber-webhooks.js 8099
SPOLLY_SECRET_KEY=sk_test_... SPOLLY_WEBHOOK_SECRETS=whsec_... SPOLLY_API_URL=http://localhost:8084 node examples/checkout.js 7400
npx -y node@22 --run test                                    # o mesmo, no Node mais antigo que se aceita
```

Os tipos verificam-se com o `tsc` de outra peça, sem o trazer como dependência:
um ficheiro `.ts` fora do repositório que importa `src/index.js` e usa cada
operação, com `tsc --strict --noEmit --module nodenext`.

## Regras que valem aqui

- **Zero dependências de execução.** ESM, Node 22 ou mais recente.
- **O contrato é o da raiz**: `contratos/openapi.yaml` e `contratos/eventos/`.
- **Dinheiro em unidades menores inteiras**, e em `bigint` à saída (regra
  `o-dinheiro.md`): nunca um `number` com casas decimais a meio de uma conta.
- **A verificação da assinatura** usa `crypto.timingSafeEqual` sobre o corpo
  bruto, e recusa um `t` fora da tolerância.
- Documentação, comentários e mensagens de erro em português europeu, sem
  travessão.
- Commits só pelos scripts da raiz (`../scripts/commit.sh`).
