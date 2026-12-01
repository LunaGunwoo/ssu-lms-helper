export type CollectionReport<T> = {
  status: 'confirmed' | 'partial' | 'failed';
  items: T[];
  checkedAt: number;
  fatal?: boolean;
};
