// MCP servisi API'ga rasm qo'yish so'rovini shu kalit bilan yuboradi. Kalit .env dagi MCP_DB_PASSWORD dan hosil qilinadi
// (ikkala servisda ham bor), shuning uchun yangi sozlama kerak emas va kalitlar almashsa o'zi yangilanadi.
import crypto from 'node:crypto';

export const imageToken = (dbPassword: string) => crypto.createHmac('sha256', dbPassword).update('td-mcp-product-image-v1').digest('hex');
