/**
 * Single source of truth for the product name. "[PRODUCT_NAME]" has not been chosen yet;
 * "Hiring Desk" is a neutral working name. Override with PRODUCT_NAME (server) or
 * VITE_PRODUCT_NAME (web build) — no other code change is needed.
 */
const fromEnv =
  (typeof process !== 'undefined' && process.env?.PRODUCT_NAME) ||
  // @ts-ignore - injected by Vite at build time in the browser bundle
  (typeof import.meta !== 'undefined' && (import.meta as any).env?.VITE_PRODUCT_NAME);

export const PRODUCT_NAME: string = fromEnv || 'Hiring Desk';
