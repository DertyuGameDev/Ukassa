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
  refreshKnowledge?: boolean;
}

export interface Message {
  id: string;
  text: string;
  role?: 'buyer' | 'staff';
}

export type AnalyzeInput = ChatContext & {
  messages: readonly Message[];
  targetId: string;
  summaries?: readonly string[];
} & ({ orderId: string; separate?: false } | { orderId?: never; separate?: boolean });

export interface ConversationInput extends ChatContext {
  messages: readonly { role: 'buyer' | 'staff'; text: string }[];
  summaries: readonly string[];
  complete: boolean;
}

export interface ConversationDigest { summary: string }

export interface FactLocator {
  sourceId?: string;
  versionId?: string;
  section?: string;
  table?: string;
  sheet?: string;
  row?: number;
  column?: string;
  recordId?: string;
  member?: string;
}

export interface ConversationReply extends ConversationDigest {
  recommendation: string;
  draft: string;
  orderRequested: boolean;
  correctedText?: string;
  callOpening?: string;
  evidence?: { source: string; quote: string; locator?: FactLocator }[];
  checks?: { label: string; status: 'confirmed' | 'missing'; source?: string; quote?: string; locator?: FactLocator }[];
}

export interface KnowledgeInput { org: string }

export interface WritingStyleProfile {
  tone: 'neutral' | 'warm' | 'formal' | 'direct';
  address: 'neutral' | 'formal' | 'informal';
  length: 'short' | 'medium' | 'detailed';
  rhythm: 'short-sentences' | 'mixed' | 'extended';
  format: 'plain' | 'paragraphs' | 'bullets';
  emoji: 'none' | 'light';
  phrases: readonly ('Понял' | 'Хорошо' | 'Давайте уточним' | 'Если удобно' | 'Подскажите')[];
}

export interface WritingStyleInput extends KnowledgeInput {
  samples: string | readonly string[];
}

export interface StyleRewriteInput extends KnowledgeInput {
  text: string;
  writingStyle: WritingStyleProfile;
}

export type UpdateWritingStyleInput = (WritingStyleInput & { action: 'generate' })
  | (KnowledgeInput & { action: 'reset' });

export interface RegisterKnowledgeInput extends KnowledgeInput { shopId: string }

export interface UploadKnowledgeChunk extends KnowledgeInput {
  shopId?: string;
  id: string;
  name: string;
  mime: string;
  size: number;
  replace?: string;
  offset: number;
  /** Base64-encoded bytes. Send at most 640,000 bytes before encoding. */
  data: string;
}

export interface KnowledgeVersion {
  id: string;
  name: string;
  size: number;
  received: number;
  indexed: 0 | 1;
  truncated?: 0 | 1;
  updated: number;
}

export interface Knowledge {
  ready: boolean;
  registered: boolean;
  autoDraft: boolean;
  autoPay: boolean;
  sourceNames: string[];
  shopId?: string;
  revision?: string;
  guide: string;
  writingStyle?: WritingStyleProfile | null;
  context: { markdown: string; revision: string; sourceCount: number; truncated: boolean } | null;
  files: (KnowledgeVersion & { mime: string })[];
  sources: { id: string; name: string; enabled: boolean; deleted: boolean; activeId: string | null; versions: KnowledgeVersion[] }[];
}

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
  addOn?: { itemId: string; forItemId: string; name: string; unitMinor: number; currency: Currency; benefit: string; source: string };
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
  conversation(payload: ConversationInput & { phase: 'digest' }, options?: RequestOptions): Promise<ConversationDigest>;
  conversation(payload: ConversationInput & { phase: 'reply'; includeEvidence?: boolean; includeLocators?: boolean },
    options?: RequestOptions): Promise<ConversationReply>;
  createWritingStyle(payload: WritingStyleInput, options?: RequestOptions): Promise<{ writingStyle: WritingStyleProfile }>;
  rewriteInStyle(payload: StyleRewriteInput, options?: RequestOptions): Promise<{ text: string }>;
  knowledge(payload: KnowledgeInput, options?: RequestOptions): Promise<Knowledge>;
  updateWritingStyle(payload: UpdateWritingStyleInput, options?: RequestOptions): Promise<Knowledge>;
  registerKnowledge(payload: RegisterKnowledgeInput, options?: RequestOptions): Promise<Knowledge>;
  uploadKnowledgeChunk(payload: UploadKnowledgeChunk, options?: RequestOptions): Promise<{ received: number; complete: boolean }>;
  getOrder(payload: CheckInput, options?: RequestOptions): Promise<Card>;
  analyze(payload: AnalyzeInput, options?: RequestOptions): Promise<Analysis>;
  confirm(payload: ConfirmInput, options?: RequestOptions): Promise<Card>;
  check(payload: CheckInput, options?: RequestOptions): Promise<Card>;
  usage(payload: UsageInput, options?: RequestOptions): Promise<Usage>;
}

/** Hashes the UTF-8 string `${channel}:${externalId}` into the API's dialog identifier. */
export function createChatId(channel: string, externalId: string): string;
