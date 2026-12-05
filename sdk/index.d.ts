export interface OtmetkaClientOptions {
  baseUrl: string | URL;
  apiKey?: string;
  timeoutMs?: number;
  fetch?: typeof globalThis.fetch;
}

export interface RequestOptions {
  signal?: AbortSignal;
  /** Applies to analyze and confirm. Reuse the same key with the same request body. */
  idempotencyKey?: string;
}

export type Mode = 'fixture' | 'live';
export type Permission = 'read' | 'analyze' | 'confirm';
export type OrganizationRole = 'admin' | 'manager' | 'integration';

export interface Health {
  status: 'ready';
  mode: Mode;
  model?: string;
}

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers: Array<{ url: string }>;
  paths: Record<string, unknown>;
  components: Record<string, unknown>;
  security: Array<Record<string, string[]>>;
}

export interface OrganizationAccess {
  id: string;
  name: string;
  role: OrganizationRole;
  permissions?: Permission[];
}

export interface Session {
  id: string;
  name: string;
  mode: Mode;
  model: string;
  organizations: OrganizationAccess[];
  checkout?: 'hosted';
  testExample?: string;
}

export interface ChatContext {
  org: string;
  chat: string;
}

export interface ContextInput extends ChatContext {
  orderId?: string;
}

export interface Message {
  id: string;
  text: string;
}

export type AnalyzeInput = ChatContext & {
  messages: readonly Message[];
  targetId: string;
} & ({ orderId: string; separate?: false } | { orderId?: never; separate?: boolean });

export interface CheckInput extends ChatContext {
  orderId: string;
}

export interface ConfirmInput extends CheckInput {
  version: number;
  approval: string;
  accepted?: boolean;
}

export interface UsageInput {
  org: string;
  month?: string;
}

export type Currency = 'RUB';
export type PaymentStatus = 'pending' | 'waiting_for_capture' | 'succeeded' | 'canceled';
export type OrderStatus = PaymentStatus | 'draft' | 'sending' | 'unknown' | 'review' | 'rejected' | 'verifying';

export interface CatalogSource {
  name: string;
  id: string;
  version: string;
  updatedAt: string;
}

export interface Item {
  id: string;
  name: string;
  quantity: number | null;
  unitMinor: number;
  currency: Currency;
  available: boolean;
  terms: string;
  source: CatalogSource;
}

export interface ReportedPrice {
  messageId: string;
  quote: string;
  amountMinor: number;
  expected: number;
  scope: 'unit' | 'total';
}

export interface Offer {
  items: Item[];
  amountMinor: number;
  currency: Currency;
  catalogFingerprint: string;
  catalogVersion: string;
  conflicts: ReportedPrice[];
  reported: ReportedPrice[];
}

export interface Payment {
  operationId: string;
  id: string | null;
  status: PaymentStatus | null;
  checked: number | null;
  url: string | null;
  reason: string | null;
  next: number | null;
  completion: string | null;
}

export interface JournalEntry {
  operationId: string | null;
  at: number;
  tool: string;
  result: string;
  ms: number | null;
  reason: string | null;
}

export interface Card {
  id: string;
  number: string;
  version: number;
  updated: number;
  snapshot: Offer;
  draft: string;
  label: string;
  status: OrderStatus;
  next: string;
  approval: string | null;
  payment: Payment | null;
  journal: JournalEntry[];
}

export interface OrderBrief {
  id: string;
  number: string;
  title: string;
  amountMinor: number;
  status: OrderStatus;
}

export interface Context {
  orders: OrderBrief[];
  card: Card | null;
}

export type Intent = 'quote' | 'purchase' | 'resend' | 'status' | 'handoff' | 'clarify';

export interface Analysis {
  intent: Intent;
  action: 'approve' | 'price_conflict' | 'quote' | 'clarify' | 'choose_order' | 'existing_order' | 'order_locked' | 'reuse_link' | 'show_status';
  reason: string;
  card?: Card;
  facts?: Item[];
  draft?: string;
}

export interface Usage {
  org: string;
  month: string;
  timezone: 'Europe/Moscow';
  processingCount: number;
  unitMinor: number;
  estimatedMinor: number;
  currency: Currency;
  verification: 'mcp-fixture' | 'yookassa-test';
}

export class OtmetkaApiError extends Error {
  constructor(status: number, code: string, message: string, retryAfterSeconds?: number | null);
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds: number | null;
}

export class OtmetkaClient {
  constructor(options: OtmetkaClientOptions);
  health(options?: RequestOptions): Promise<Health>;
  openapi(options?: RequestOptions): Promise<OpenApiDocument>;
  session(options?: RequestOptions): Promise<Session>;
  context(payload: ContextInput, options?: RequestOptions): Promise<Context>;
  getOrder(payload: CheckInput, options?: RequestOptions): Promise<Card>;
  analyze(payload: AnalyzeInput, options?: RequestOptions): Promise<Analysis>;
  confirm(payload: ConfirmInput, options?: RequestOptions): Promise<Card>;
  check(payload: CheckInput, options?: RequestOptions): Promise<Card>;
  usage(payload: UsageInput, options?: RequestOptions): Promise<Usage>;
}

/** Hashes the UTF-8 string `${channel}:${externalId}` into the API's dialog identifier. */
export function createChatId(channel: string, externalId: string): string;
