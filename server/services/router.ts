import { z } from "zod";
import {
  adminProcedure,
  protectedProcedure,
  publicProcedure,
  router,
} from "../_core/trpc";
import {
  SERVICE_LIST,
  SERVICE_CATALOG,
  SERVICE_KEYS,
  type ServiceType,
} from "../service-catalog";
import { ORDER_STATUSES, type OrderStatus } from "../../shared/const";
import * as db from "../db";
import { createPaymentCheckout } from "../stripe-service";

const serviceKeyEnum = z.enum(SERVICE_KEYS as [ServiceType, ...ServiceType[]]);
const orderStatusEnum = z.enum(
  ORDER_STATUSES as unknown as [OrderStatus, ...OrderStatus[]]
);

export const servicesRouter = router({
  catalog: publicProcedure.query(() => {
    return SERVICE_LIST;
  }),

  myOrders: protectedProcedure.query(async ({ ctx }) => {
    return await db.getServiceOrdersByUser(ctx.user.id);
  }),

  allOrders: adminProcedure.query(async () => {
    return await db.getAllServiceOrders();
  }),

  updateStatus: adminProcedure
    .input(
      z.object({
        id: z.number(),
        status: orderStatusEnum,
      })
    )
    .mutation(async ({ input }) => {
      await db.updateServiceOrderStatus(input.id, input.status);
      return { success: true };
    }),

  checkout: protectedProcedure
    .input(
      z.object({
        serviceKey: serviceKeyEnum.optional(),
        serviceType: serviceKeyEnum.optional(),
        origin: z.string().optional(),
        businessName: z.string().optional(),
        businessType: z.string().optional(),
        businessUrl: z.string().optional(),
        notes: z.string().optional(),
        targetUrls: z.array(z.string().url()).max(25).optional(),
        readOnlyAuthorization: z.boolean().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const key = input.serviceKey ?? input.serviceType;
      if (!key) throw new Error("serviceKey or serviceType is required");
      const service = SERVICE_CATALOG[key];
      if (service.available === false) {
        throw new Error(
          "This service is not currently available for purchase."
        );
      }

      const targetUrls = input.targetUrls ?? [];
      let serviceOrderDetails: Record<string, unknown> | undefined;
      if (service.requiresReadOnlyAuthorization) {
        if (input.readOnlyAuthorization !== true) {
          throw new Error(
            "Explicit authorization for read-only endpoint checks is required."
          );
        }
        if (targetUrls.length < 1 || targetUrls.length > 25) {
          throw new Error(
            "Supply between 1 and 25 public URLs for verification."
          );
        }
        if (
          targetUrls.some(value => {
            const protocol = new URL(value).protocol;
            return protocol !== "http:" && protocol !== "https:";
          })
        ) {
          throw new Error("Only public HTTP and HTTPS URLs are accepted.");
        }
        serviceOrderDetails = {
          targetUrls,
          authorization: {
            confirmed: true,
            confirmedAt: new Date().toISOString(),
            statement:
              "I confirm that I am authorized to request read-only checks of the public URLs I submit and accept the stated scope and restrictions. I understand that admin credentials, payment transactions, paid RPC/API calls, production changes, penetration testing, fuzzing and load testing are excluded.",
            version: "public-mcp-x402-pilot-v1",
          },
        };
      }

      const { url, sessionId } = await createPaymentCheckout({
        userId: ctx.user.id,
        userEmail: ctx.user.email || "",
        userName: ctx.user.name || "",
        description: service.name,
        amount: service.price,
        origin: input.origin ?? "https://authichain.com",
        stripePriceId: service.automaticTax ? service.stripePriceId : undefined,
        automaticTax: service.automaticTax === true,
        metadata: {
          service_key: service.key,
          type: "one_time_service",
          business_name: input.businessName || "",
          business_type: input.businessType || "",
          business_url: input.businessUrl || "",
          notes: input.notes || "",
          ...(serviceOrderDetails
            ? {
                scope_version: "public-mcp-x402-pilot-v1",
                read_only_authorization: "confirmed",
              }
            : {}),
        },
      });

      await db.createServiceOrder({
        userId: ctx.user.id,
        serviceType: service.key,
        status: "pending",
        amount: String(service.price),
        stripeSessionId: sessionId,
        customerName: ctx.user.name || null,
        details: serviceOrderDetails,
      });

      return { checkoutUrl: url };
    }),
});
