import { describe, expect, it } from 'vitest';
import {
  businessRegistrationSchema,
  getPasswordStrength,
  loginCredentialsSchema,
  passwordResetRequestSchema,
  rejectionReasonSchema,
  vaultMetadataInputSchema,
} from '@/lib/validation';

const validRegistration = {
  companyName: 'Sunrise Bakery Inc.',
  tradeName: 'Sunrise Bakeshop',
  tin: '123-456-789-000',
  rdoCode: '049',
  taxClassification: 'VAT' as const,
  contactInfo: '09171234567',
  email: 'owner@sunrise.ph',
  password: 'StrongPassword1!',
  confirmPassword: 'StrongPassword1!',
  acceptedTerms: true as const,
};

describe('validation — business registration & compliance', () => {
  it('accepts a valid business registration with accepted terms', () => {
    const res = businessRegistrationSchema.safeParse(validRegistration);
    expect(res.success).toBe(true);
  });

  it('rejects registration when Terms & Privacy consent is unchecked', () => {
    const res = businessRegistrationSchema.safeParse({
      ...validRegistration,
      acceptedTerms: false,
    });
    expect(res.success).toBe(false);
  });

  it('rejects mismatched passwords and weak passwords', () => {
    expect(
      businessRegistrationSchema.safeParse({
        ...validRegistration,
        confirmPassword: 'DifferentPassword1!',
      }).success
    ).toBe(false);

    expect(
      businessRegistrationSchema.safeParse({
        ...validRegistration,
        password: 'short',
        confirmPassword: 'short',
      }).success
    ).toBe(false);

    expect(getPasswordStrength('StrongPassword1!').score).toBe(4);
    expect(getPasswordStrength('abc').score).toBe(0);
  });

  it('rejects invalid TIN lengths while allowing blank TIN', () => {
    expect(
      businessRegistrationSchema.safeParse({ ...validRegistration, tin: '12345' }).success
    ).toBe(false);
    expect(
      businessRegistrationSchema.safeParse({ ...validRegistration, tin: '' }).success
    ).toBe(true);
    expect(
      businessRegistrationSchema.safeParse({ ...validRegistration, tin: '123456789' }).success
    ).toBe(true);
  });

  it('validates login credentials and rejection reasons', () => {
    expect(loginCredentialsSchema.safeParse({ identifier: '', password: 'x' }).success).toBe(false);
    expect(loginCredentialsSchema.safeParse({ identifier: 'admin', password: 'pw' }).success).toBe(true);
    expect(rejectionReasonSchema.safeParse('no').success).toBe(false);
    expect(rejectionReasonSchema.safeParse('Incomplete TIN verification').success).toBe(true);
  });

  it('blocks path traversal in vault metadata', () => {
    const base = {
      clientDirectoryId: 'client-1',
      fileName: 'report.xlsx',
      storagePath: 'client-1/2026/report.xlsx',
      bucketName: 'ledger-vault',
      sizeBytes: 1024,
      taxYear: '2026',
      taxPeriod: 'JANUARY-2026',
      entryScope: 'SLP' as const,
      previewHeaders: ['DATE'],
      previewRows: [['01/01/2026']],
      uploadedBy: 'user-1',
      uploadedByEmail: 'a@b.com',
    };
    expect(vaultMetadataInputSchema.safeParse(base).success).toBe(true);
    expect(
      vaultMetadataInputSchema.safeParse({ ...base, storagePath: '../secret.xlsx' }).success
    ).toBe(false);
    expect(
      vaultMetadataInputSchema.safeParse({ ...base, fileName: 'dir/evil.xlsx' }).success
    ).toBe(false);
  });

  it('validates password reset request schema', () => {
    expect(
      passwordResetRequestSchema.safeParse({
        username: 'client@sunrise.ph',
        newPassword: 'NewPassword1',
        confirmPassword: 'NewPassword1',
        note: 'Forgot old password',
      }).success
    ).toBe(true);
    expect(
      passwordResetRequestSchema.safeParse({
        username: 'client@sunrise.ph',
        newPassword: 'NewPassword1',
        confirmPassword: 'OtherPassword1',
      }).success
    ).toBe(false);
    expect(
      passwordResetRequestSchema.safeParse({
        username: 'client@sunrise.ph',
        newPassword: 'short',
        confirmPassword: 'short',
      }).success
    ).toBe(false);
    expect(
      passwordResetRequestSchema.safeParse({
        username: 'has space',
        newPassword: 'NewPassword1',
        confirmPassword: 'NewPassword1',
      }).success
    ).toBe(false);
  });
});
