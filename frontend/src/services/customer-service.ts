/**
 * Customer Service — permanent person identity.
 * One customer can have many leads (sales opportunities).
 */
import apiClient from "@/lib/api-client";

const PREFIX = "/customers";

export interface Customer {
    id: string;
    first_name: string;
    last_name?: string;
    full_name?: string;
    phone?: string;
    email?: string;
    alternate_phone?: string;
    whatsapp?: string;
    address?: string;
    city?: string;
    state?: string;
    postal_code?: string;
    country?: string;
    date_of_birth?: string;
    company?: string;
    job_title?: string;
    preferred_contact_method?: string;
    preferred_contact_time?: string;
    source_first_touch?: string;
    credit_score?: number | null;
    lifetime_value: number;
    meta_data: Record<string, unknown>;
    created_at: string;
    updated_at: string;
}

export interface CustomerBrief {
    id: string;
    first_name: string;
    last_name?: string;
    full_name?: string;
    phone?: string;
    email?: string;
    alternate_phone?: string;
    address?: string;
    city?: string;
    state?: string;
    postal_code?: string;
    country?: string;
    date_of_birth?: string;
    company?: string;
    job_title?: string;
    preferred_contact_method?: string;
    preferred_contact_time?: string;
}

export interface CustomerListResponse {
    items: Customer[];
    total: number;
    page: number;
    page_size: number;
    pages: number;
}

export interface Customer360 extends Customer {
    leads: any[];       // LeadResponse objects
    total_leads: number;
    active_leads: number;
}

export interface CustomerMapItem {
    id: string;
    first_name: string;
    last_name?: string;
    full_name?: string;
    phone?: string;
    email?: string;
    city?: string;
    state?: string;
    postal_code?: string;
    company?: string;
    lifetime_value: number;
    latest_lead_id?: string | null;
    status_label?: string | null;
    status_name?: string | null;
    status_color?: string | null;
    is_converted?: boolean;
    dealership_store_id?: string | null;
    dealership_store_name?: string | null;
    source?: string | null;
    campaign_name?: string | null;
    lost_reason?: string | null;
}

export interface CustomerZipCluster {
    zip_code: string;
    place: string;
    latitude: number;
    longitude: number;
    customer_count: number;
    total_lifetime_value: number;
    customers: CustomerMapItem[];
}

export interface PartnerStoreMapPin {
    id: string;
    name: string;
    brand?: string | null;
    address?: string | null;
    city?: string | null;
    state?: string | null;
    postal_code?: string | null;
    google_place_url?: string | null;
    is_active?: boolean;
    latitude: number;
    longitude: number;
}

export interface CustomerMapResponse {
    clusters: CustomerZipCluster[];
    stores?: PartnerStoreMapPin[];
    total_customers: number;
    mapped_customers: number;
    unmapped_customers: number;
    total_zip_codes: number;
    mapped_sold_customers?: number;
    unmapped_sold_customers?: number;
}

export function getCustomerFullName(c: CustomerBrief | Customer | CustomerMapItem): string {
    if ((c as any).full_name) return (c as any).full_name;
    return [c.first_name, c.last_name].filter(Boolean).join(" ") || "Unknown";
}

export interface CustomerLeadFilterParams {
    search?: string;
    postal_code?: string;
    stage_id?: string;
    sold_only?: boolean;
    has_checkin?: boolean;
    source?: string;
    campaign_mapping_id?: string;
    partner_store_id?: string;
    partner_store_ids?: string;
    assigned_to?: string;
    date_from?: string;
    date_to?: string;
    lost_reason?: string;
    include_sold_in_period?: boolean;
}

export const CustomerService = {
    async list(params: CustomerLeadFilterParams & { page?: number; page_size?: number } = {}): Promise<CustomerListResponse> {
        const response = await apiClient.get(`${PREFIX}/`, { params });
        return response.data;
    },

    async getMap(params: CustomerLeadFilterParams = {}): Promise<CustomerMapResponse> {
        const response = await apiClient.get(`${PREFIX}/map`, { params });
        return response.data;
    },

    async get(id: string): Promise<Customer360> {
        const response = await apiClient.get(`${PREFIX}/${id}`);
        return response.data;
    },

    async create(data: Partial<Customer>): Promise<Customer> {
        const response = await apiClient.post(`${PREFIX}/`, data);
        return response.data;
    },

    async update(id: string, data: Partial<Customer>): Promise<Customer> {
        const response = await apiClient.patch(`${PREFIX}/${id}`, data);
        return response.data;
    },

    async getLeads(customerId: string): Promise<{ items: any[]; total: number }> {
        const response = await apiClient.get(`${PREFIX}/${customerId}/leads`);
        return response.data;
    },
};
