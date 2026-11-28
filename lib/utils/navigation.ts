export interface NavItem {
  label: string;
  href: string;
  icon: string;
}

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

/**
 * Icon names map to lucide-react icons in components/layout/nav-icons.tsx.
 * Kept as strings so nav config stays serializable.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    items: [{ label: "Dashboard", href: "/dashboard", icon: "layout-dashboard" }],
  },
  {
    label: "Orders",
    items: [
      { label: "Reserved", href: "/orders/reserved", icon: "clock" },
      { label: "Paid", href: "/orders/paid", icon: "badge-check" },
      { label: "Booked", href: "/orders/booking", icon: "clipboard-list" },
      { label: "Shipped", href: "/orders/shipped", icon: "truck" },
      { label: "Branch Collect", href: "/orders/branch-collect", icon: "map-pin" },
      { label: "Completed", href: "/orders/completed", icon: "check-circle-2" },
      { label: "Cancelled", href: "/orders/cancelled", icon: "x-circle" },
      { label: "RTO", href: "/orders/rto", icon: "rotate-ccw" },
    ],
  },
  {
    label: "Products",
    items: [
      { label: "Products", href: "/products", icon: "package" },
      { label: "Categories", href: "/categories", icon: "tags" },
    ],
  },
  {
    label: "Other",
    items: [
      { label: "Commission", href: "/commission", icon: "credit-card" },
      { label: "Financial Reports", href: "/reports", icon: "bar-chart-3" },
    ],
  },
  {
    items: [{ label: "Customers", href: "/customers", icon: "users" }],
  },
  {
    label: "Developer",
    items: [
      { label: "Account Management", href: "/accounts", icon: "user-cog" },
    ],
  },
];
