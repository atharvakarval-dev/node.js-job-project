/**
 * Tenant management service.
 *
 * Handles tenant creation, retrieval, and JWT token generation.
 * All database operations use Drizzle ORM with the `tenants` table.
 *
 * @module services/tenant.service
 */
import { eq } from 'drizzle-orm';
import { db } from '../config/database.js';
import { tenants } from '../models/schema.js';
import type { Tenant, CreateTenantRequest, TenantSettings } from '../models/types.js';
import { AppError } from '../models/types.js';

/**
 * JWT sign function signature expected by `generateToken`.
 * Matches Fastify's `app.jwt.sign` method.
 */
type JwtSignFunction = (
  payload: { tenantId: string; tenantName: string },
  options?: { expiresIn?: string | number },
) => string;

/**
 * Service class for managing tenants in a multi-tenant RAG system.
 */
export class TenantService {
  /**
   * Create a new tenant.
   *
   * Generates a URL-safe slug from the tenant name if one is not provided.
   * Throws a conflict error if a tenant with the same slug already exists.
   *
   * @param data - The tenant creation request payload
   * @returns The newly created tenant record
   * @throws {AppError} 409 if a tenant with the same slug already exists
   */
  async createTenant(data: CreateTenantRequest): Promise<Tenant> {
    const slug = data.slug ?? TenantService.generateSlug(data.name);

    // Check for slug uniqueness before insert
    const existing = await db
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.slug, slug))
      .limit(1);

    if (existing.length > 0) {
      throw AppError.conflict(`A tenant with slug "${slug}" already exists`);
    }

    const [inserted] = await db
      .insert(tenants)
      .values({
        name: data.name,
        slug,
        settings: {},
      })
      .returning();

    if (!inserted) {
      throw AppError.internal('Failed to create tenant');
    }

    return TenantService.toTenant(inserted);
  }

  /**
   * Retrieve a tenant by its UUID.
   *
   * @param id - The tenant UUID
   * @returns The tenant record, or null if not found
   */
  async getTenantById(id: string): Promise<Tenant | null> {
    const [row] = await db
      .select()
      .from(tenants)
      .where(eq(tenants.id, id))
      .limit(1);

    if (!row) {
      return null;
    }

    return TenantService.toTenant(row);
  }

  /**
   * Generate a signed JWT for a given tenant.
   *
   * @param tenant - The tenant to generate a token for
   * @param jwtSign - The JWT signing function (typically `fastify.jwt.sign`)
   * @returns A signed JWT string
   */
  async generateToken(tenant: Tenant, jwtSign: JwtSignFunction): Promise<string> {
    return jwtSign(
      {
        tenantId: tenant.id,
        tenantName: tenant.name,
      },
      { expiresIn: '7d' },
    );
  }

  /**
   * Generate a URL-safe slug from a tenant name.
   *
   * Converts to lowercase, replaces whitespace with hyphens,
   * strips non-alphanumeric characters (except hyphens), and
   * collapses consecutive hyphens.
   *
   * @param name - The human-readable tenant name
   * @returns A URL-safe slug string
   */
  static generateSlug(name: string): string {
    return name
      .toLowerCase()
      .trim()
      .replace(/\s+/g, '-')        // Replace whitespace with hyphens
      .replace(/[^a-z0-9-]/g, '')  // Remove special characters
      .replace(/-+/g, '-')         // Collapse consecutive hyphens
      .replace(/^-|-$/g, '');      // Trim leading/trailing hyphens
  }

  /**
   * Map a raw database row to the typed Tenant interface.
   *
   * @param row - The raw row from the tenants table
   * @returns A fully typed Tenant object
   */
  private static toTenant(row: typeof tenants.$inferSelect): Tenant {
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      settings: row.settings as TenantSettings,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

/**
 * Singleton instance of TenantService.
 */
export const tenantService = new TenantService();
