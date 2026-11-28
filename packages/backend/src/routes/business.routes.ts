/**
 * Business Routes
 *
 * GET  /api/business - Get business info
 * PUT  /api/business - Update business info
 */

import { Router, Request, Response, NextFunction } from 'express';
import type { StorageService } from '../services/storage.service.js';
import type { BusinessDto, UpdateBusinessDto, BusinessResponseDto } from '@crm-local/shared';
import { assertPlainObject } from '../utils/validation.js';

export function createBusinessRoutes(storage: StorageService): Router {
  const router = Router();

  // Get business info
  router.get(
    '/',
    (_req: Request, res: Response<BusinessResponseDto | { business: null }>): void => {
      const db = storage.getDatabase();
      res.json({ business: db.business });
    }
  );

  // Update business info
  router.put(
    '/',
    async (
      req: Request<object, BusinessResponseDto, UpdateBusinessDto>,
      res: Response<BusinessResponseDto>,
      next: NextFunction
    ): Promise<void> => {
      try {
        assertPlainObject(req.body);
        const data = req.body;
        const now = new Date().toISOString();
        let updatedBusiness: BusinessDto | null = null;

        await storage.updateDatabase((db) => {
          if (db.business) {
            const existingBankDetails = db.business.bankDetails;
            const bankDetails = data.bankDetails
              ? {
                  bankName: data.bankDetails.bankName ?? existingBankDetails?.bankName ?? '',
                  accountHolder:
                    data.bankDetails.accountHolder ?? existingBankDetails?.accountHolder ?? '',
                  iban: data.bankDetails.iban ?? existingBankDetails?.iban ?? '',
                  bic: data.bankDetails.bic ?? existingBankDetails?.bic,
                }
              : existingBankDetails;

            updatedBusiness = {
              name: data.name ?? db.business.name,
              address: data.address
                ? { ...db.business.address, ...data.address }
                : db.business.address,
              phone: data.phone ?? db.business.phone,
              email: data.email ?? db.business.email,
              website: data.website !== undefined ? data.website : db.business.website,
              taxId: data.taxId !== undefined ? data.taxId : db.business.taxId,
              chamberOfCommerce:
                data.chamberOfCommerce !== undefined
                  ? data.chamberOfCommerce
                  : db.business.chamberOfCommerce,
              logo: data.logo !== undefined ? data.logo : db.business.logo,
              bankDetails,
              updatedAt: now,
            };
          } else {
            updatedBusiness = {
              name: data.name ?? '',
              address: data.address
                ? {
                    street: data.address.street ?? '',
                    city: data.address.city ?? '',
                    state: data.address.state ?? '',
                    postalCode: data.address.postalCode ?? '',
                    country: data.address.country ?? '',
                  }
                : { street: '', city: '', state: '', postalCode: '', country: '' },
              phone: data.phone ?? '',
              email: data.email ?? '',
              website: data.website,
              taxId: data.taxId,
              chamberOfCommerce: data.chamberOfCommerce,
              logo: data.logo,
              bankDetails: data.bankDetails
                ? {
                    bankName: data.bankDetails.bankName ?? '',
                    accountHolder: data.bankDetails.accountHolder ?? '',
                    iban: data.bankDetails.iban ?? '',
                    bic: data.bankDetails.bic,
                  }
                : undefined,
              updatedAt: now,
            };
          }

          db.business = updatedBusiness;
        });

        res.json({ business: updatedBusiness as unknown as BusinessDto });
      } catch (error) {
        next(error);
      }
    }
  );

  return router;
}
