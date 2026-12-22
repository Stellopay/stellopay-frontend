import React from "react";

// UI component prop types
export interface TextInputProps {
  label?: string;
  value: string;
  icon?: React.ReactNode;
  placeholder?: string;
  onChange: (value: string) => void;
  type?: "text" | "number";
}

export interface TextareaInputProps {
  label?: string;
  value: string;
  icon?: React.ReactNode;
  placeholder?: string;
  onChange: (value: string) => void;
  rows?: number;
  maxLength?: number;
}

export interface EmailInputProps {
  value: string;
  onChange: (value: string) => void;
}

export interface FaqCardProps {
  title: string;
  subtitle: string;
  link?: string;
  highlightQuery?: string;
  icon?: React.ReactNode;
  articleCount?: number;
}

export interface SupportTabsProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  children?: React.ReactNode;
}

export interface ToggleCardProps {
  title: string;
  description?: string;
  badge?: string;
  enabled: boolean;
  disabled?: boolean;
  onToggle: (enabled: boolean) => void;
  /** When set, adds a data-search-label attribute for cross-tab search highlighting. */
  searchLabel?: string;
}

export interface NotificationProps {
  className?: string;
  notifications: import("./notification-item").NotificationItem[];
  onMarkAllAsRead?: () => void;
}

export interface AppLayoutProps {
  children: React.ReactNode;
}

/**
 * Canonical pagination props used by TransactionsPagination.
 * itemsPerPage defaults to 10; onPageChange is optional (read-only mode).
 */
export interface TransactionsPaginationProps {
  /** `null` when the backend cannot report an exact total. */
  totalItems: number | null;
  currentPage?: number;
  itemsPerPage?: number;
  onPageChange?: (page: number) => void;
}

/**
 * @deprecated Use TransactionsPaginationProps instead.
 * Kept for backward compatibility; consumers should migrate to
 * TransactionsPagination from components/transactions/transactions-pagination.
 */
export interface PaginationProps {
  currentPage: number;
  totalPages: number;
  totalItems: number;
  onPageChange: (page: number) => void;
}

// UI library component types
export type PaginationLinkProps = {
  isActive?: boolean;
} & Pick<
  React.ComponentProps<typeof import("@/components/ui/button").Button>,
  "size"
> &
  React.ComponentProps<"a">;

export type FormItemContextValue = {
  id: string;
};
