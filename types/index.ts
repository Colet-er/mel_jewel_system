export type UserRole = "developer" | "owner" | "admin" | "staff" | "viewer";

export interface Profile {
  id: string;
  email: string;
  full_name: string | null;
  role: UserRole;
  created_at: string;
  updated_at: string;
}

export type OrderStatus =
  | "reserved"
  | "paid"
  | "booked"
  | "shipped"
  | "branch_collect"
  | "claimed"
  | "completed"
  | "cancelled"
  | "rto";

export type ReservationType = "regular" | "cod" | "pasabuy" | "pasabuy_cod";

export interface Customer {
  id: string;
  /** Recipient name; optional (NULL when not provided). */
  name: string | null;
  address: string | null;
  email: string | null;
  phone: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface Category {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface Product {
  id: string;
  name: string;
  sku: string | null;
  category_id: string | null;
  price: number;
  cost: number;
  stock: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface OrderItem {
  id: string;
  order_id: string;
  product_id: string | null;
  quantity: number;
  unit_price: number;
  line_total: number;
  /** Position within the order (0 = first). Added in migration 0033. */
  sort_order?: number | null;
  /** Description saved for this line (0033). Overlaid onto product.name when present. */
  item_name?: string | null;
  /** Code saved for this line (0033). Overlaid onto product.sku when item_name is present. */
  item_code?: string | null;
  product?: {
    name: string;
    cost: number;
    sku?: string | null;
    category?: {
      name: string;
    } | null;
  } | null;
}

export type PaymentKind = "downpayment" | "balance";

export interface OrderPayment {
  id: string;
  order_id: string;
  kind: PaymentKind;
  amount: number;
  payment_method: string;
  reference_number: string | null;
  notes: string | null;
  recorded_by: string | null;
  created_at: string;
  evidence?: PaymentEvidence[];
}

export interface PaymentEvidence {
  id: string;
  payment_id: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  created_by: string;
  created_at: string;
}

export interface ReservationLineItemInput {
  id?: string;
  itemName: string;
  itemCode?: string;
  category?: string;
  quantity: number;
  unitPrice: number;
}

export interface ReservationInput {
  invoiceNumber?: string;
  fbName?: string;
  customerName: string;
  customerAddress: string;
  phone: string;
  items?: ReservationLineItemInput[];
  itemName?: string;
  itemCode?: string;
  category?: string;
  quantity?: number;
  amount: number;
  discount: number;
  shippingFee: number;
  downpayment: number;
  downpaymentMethod: string;
  type: ReservationType;
  compileTargetOrderId?: string;
  /** Live or Chat. Omitted (undefined) leaves the order's source unchanged. */
  orderSource?: "live" | "chat" | null;
}

export interface Order {
  id: string;
  order_number: string;
  status: OrderStatus;
  customer_id: string | null;
  total_amount: number;
  discount?: number | null;
  shipping_fee?: number | null;
  notes: string | null;
  reservation_type?: ReservationType | null;
  reserved_until: string | null;
  paid_at: string | null;
  booked_at?: string | null;
  tracking_number?: string | null;
  /** Reference from the LBC booking system, entered on BOOK (0035). Not the tracking no. or claim code. */
  booking_reference?: string | null;
  /** When the order moved to Branch Collect (0035). */
  branch_collect_at?: string | null;
  /** When a fully paid shipped order was marked Completed (0035). */
  completed_at?: string | null;
  /** Courier label (see lib/utils/delivery-status.ts). */
  delivery_status?: string | null;
  shipped_at?: string | null;
  claimed_at?: string | null;
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  rto_at?: string | null;
  rto_reason?: string | null;
  rto_notes?: string | null;
  /** Where the order was taken (Live or Chat). */
  order_source?: "live" | "chat" | null;
  /** COD orders only: code needed to claim the COD money. */
  claim_code?: string | null;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  customer?: {
    /** Recipient name; optional (NULL when not provided). */
    name: string | null;
    fb_name?: string | null;
    phone?: string | null;
    address?: string | null;
  } | null;
  items?: Pick<
    OrderItem,
    "id" | "quantity" | "unit_price" | "line_total" | "product" | "sort_order" | "item_name" | "item_code"
  >[];
  payments?: (Pick<OrderPayment, "kind" | "amount"> & Partial<Omit<OrderPayment, "kind" | "amount">> & { evidence?: PaymentEvidence[] })[];
}

export interface Commission {
  id: string;
  worker_name: string;
  date: string;
  related_order_id: string | null;
  description: string | null;
  amount: number;
  status: "paid" | "unpaid";
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  related_order?: {
    id: string;
    order_number: string;
    status: OrderStatus;
    total_amount: number;
    customer?: {
      name: string;
      fb_name?: string | null;
    } | null;
    items?: {
      id: string;
      quantity: number;
      unit_price: number;
      line_total: number;
      product?: {
        name: string;
        sku?: string | null;
      } | null;
    }[];
  } | null;
}

export interface MoissaniteSku {
  id: string;
  sku: string;
  item_name: string;
  description: string | null;
  setting: string | null;
  cost: number;
  selling_price: number;
  status: "active" | "low_stock" | "out_of_stock" | "archived";
  category_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface Collection {
  id: string;
  order_id: string;
  customer_id: string;
  amount: number;
  payment_method: string;
  reference_number: string | null;
  notes: string | null;
  collected_by: string | null;
  collected_at: string;
  created_at: string;
  order?: {
    id: string;
    order_number: string;
    status: OrderStatus;
    reservation_type?: ReservationType | null;
    order_source?: "live" | "chat" | null;
    total_amount: number;
    customer?: {
      name: string;
      fb_name?: string | null;
    } | null;
  } | null;
  customer?: {
    /** Recipient name; optional (NULL when not provided). */
    name: string | null;
    fb_name?: string | null;
    phone?: string | null;
    address?: string | null;
  } | null;
}
