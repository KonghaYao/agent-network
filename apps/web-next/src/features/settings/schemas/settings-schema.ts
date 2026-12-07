import { z } from 'zod';

export const profileFormSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2, '显示名称至少需要 2 个字符')
    .max(32, '显示名称最多 32 个字符'),
});

export type ProfileFormValues = z.infer<typeof profileFormSchema>;
