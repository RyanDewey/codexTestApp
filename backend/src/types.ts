export type Role = "customer" | "admin";

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  theme_color: string;
  stripe_account_id: string | null;
}

export interface MenuItem {
  id: string;
  tenant_id: string;
  name: string;
  description: string;
  price_cents: number;
  image_url: string | null;
  is_active: boolean;
}

export interface OrderItemInput {
  menuItemId: string;
  quantity: number;
}
