/*!
 * NuCRM Enterprise — Property of abetworks.in
 * Copyright (c) 2026 abetworks.in. All Rights Reserved.
 * Proprietary & confidential. Unauthorized copying or distribution is prohibited.
 */
/**
 * NuCRM UI Components
 *
 * Complete barrel for the shared component layer (#4136). Everything here is a
 * named export from `components/ui/*.tsx`; `data-table.tsx` is the single source
 * of truth for DataTable (the old optimized copy had no consumers).
 */

export { Alert, AlertTitle, AlertDescription, alertVariants } from './alert';

export { Badge } from './badge';
export type { BadgeProps } from './badge';

export { BottomSheet } from './bottom-sheet';
export { BulkActionBar } from './bulk-action-bar';

export { Button } from './button';
export type { ButtonProps } from './button';

export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from './card';

export { Checkbox } from './checkbox';

export { ConfirmDialog, ConfirmWithInput, confirmThen, toastWithUndo } from './confirm-dialog';

export { DataTable } from './data-table';
export type { DataTableProps, BulkAction, EmptyStateProps } from './data-table';
export { createSortableHeader } from './data-table-sortable-header';

export { DeleteConfirmDialog, BulkDeleteConfirmDialog } from './delete-confirm';

export {
  Dialog,
  DialogPortal,
  DialogOverlay,
  DialogClose,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from './dialog';

export {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuCheckboxItem,
  DropdownMenuRadioItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuGroup,
  DropdownMenuPortal,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuRadioGroup,
} from './dropdown-menu';

export { ErrorBoundary, withErrorBoundary } from './error-boundary';
export { InlineEdit } from './inline-edit';

export { Input } from './input';
export type { InputProps } from './input';

export { labelFieldControl } from './label-field-controls';
export { LanguageSwitcher } from './language-switcher';
export { MobileCard, MobileCardList } from './mobile-card';
export { OptimizedImage, Avatar } from './optimized-image';
export { PromptDialog } from './prompt-dialog';
export { PullToRefresh } from './pull-to-refresh';
export { Skeleton } from './skeleton';
export { SkipLink } from './skip-link';
export { Swipeable } from './swipeable';

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
  TableCaption,
} from './table';
