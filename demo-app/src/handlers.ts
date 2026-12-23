import { loadUsers } from "./data.js";

export interface AppResponse {
  status: number;
  body: unknown;
}

export interface OrderItem {
  sku: string;
  price: number;
  qty: number;
}

export class UpstreamTimeoutError extends Error {
  readonly code = "ETIMEDOUT";

  constructor(host: string) {
    super(`connect ETIMEDOUT ${host}`);
    this.name = "UpstreamTimeoutError";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Seeded bug 1: users imported without an address crash the profile lookup.
export function getUserProfile(rawId: string): AppResponse {
  const id = Number(rawId);
  const user = loadUsers().find((candidate) => candidate.id === id);
  if (!user) {
    return { status: 404, body: { error: "user_not_found" } };
  }
  return { status: 200, body: { id: user.id, name: user.name, city: user.address.city.toUpperCase() } };
}

// Seeded bug 2: a coupon without a ":value" part crashes the order total.
export function applyCoupon(total: number, coupon: string): number {
  const parts = coupon.split(":");
  const percent = Number(parts[1].trim());
  return Math.round(total * (100 - percent)) / 100;
}

function parseItems(value: unknown): OrderItem[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const items: OrderItem[] = [];
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.sku !== "string" || typeof entry.price !== "number" || typeof entry.qty !== "number") {
      return null;
    }
    items.push({ sku: entry.sku, price: entry.price, qty: entry.qty });
  }
  return items;
}

export function createOrder(body: unknown): AppResponse {
  if (!isRecord(body)) {
    return { status: 400, body: { error: "invalid_body" } };
  }
  const items = parseItems(body.items);
  if (!items) {
    return { status: 400, body: { error: "invalid_items" } };
  }
  let total = items.reduce((sum, item) => sum + item.price * item.qty, 0);
  if (typeof body.coupon === "string") {
    total = applyCoupon(total, body.coupon);
  }
  return { status: 201, body: { orderId: `order-${items.length}-${Math.round(total * 100)}`, total } };
}

// Largest length the Array constructor accepts.
const MAX_PAGE_SIZE = 2 ** 32 - 1;

// Seeded bug 3: only NaN was rejected, so a negative page size reached the array constructor.
export function buildPage(size: number): string[] {
  return new Array<string>(size).fill("").map((_, index) => `order-${index + 1}`);
}

export function listOrders(rawLimit: string): AppResponse {
  const limit = Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 0 || limit > MAX_PAGE_SIZE) {
    return { status: 400, body: { error: "invalid_limit" } };
  }
  const orders = buildPage(limit);
  return { status: 200, body: { count: orders.length, orders } };
}

// Infrastructure failure: the inventory service is unreachable in this demo.
export async function callInventoryService(): Promise<number> {
  await new Promise((resolve) => setTimeout(resolve, 20));
  throw new UpstreamTimeoutError("inventory-service:443");
}

export async function getInventory(upstream: () => Promise<number> = callInventoryService): Promise<AppResponse> {
  const stock = await upstream();
  return { status: 200, body: { stock } };
}
