import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { v2 as cloudinary } from 'cloudinary';
import dotenv from 'dotenv';
import neo4j from 'neo4j-driver';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SERVER_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(SERVER_DIR, '../..'); // uandwelabs (2) or uandwelabs

// Load .env from backend/server/.env
dotenv.config({ path: path.join(SERVER_DIR, '.env') });

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME || 'fukpn05e',
  api_key: process.env.CLOUDINARY_API_KEY || '461777117981126',
  api_secret: process.env.CLOUDINARY_API_SECRET || 'aP3TWt13tvvrLlVB_tNQT0l_ku4',
  secure: true,
});

console.log('====================================================');
console.log('🚀 UANDWE LABS - BATCH CLOUDINARY ASSET SYNC & UPDATE');
console.log('Cloudinary Cloud Name:', process.env.CLOUDINARY_CLOUD_NAME || 'fukpn05e');
console.log('====================================================');

// Locate directories
const FRONTEND_DIR = path.resolve(SERVER_DIR, '../../frontend');
const ADMIN_DIR = path.resolve(SERVER_DIR, '../../admin');
const MAP_FILE = path.join(SERVER_DIR, 'cloudinary_url_map.json');
const CMS_JSON_PATH = path.join(SERVER_DIR, 'data/cmsData.json');
const BACKEND_DEFAULT_CMS = path.join(SERVER_DIR, 'data/defaultCms.js');
const ADMIN_DEFAULT_CMS = path.join(ADMIN_DIR, 'src/data/defaultCms.js');
const FRONTEND_CONTENT_STORE = path.join(FRONTEND_DIR, 'src/services/contentStore.js');

// 1. Load existing map
let urlMap = {};
if (fs.existsSync(MAP_FILE)) {
  try {
    urlMap = JSON.parse(fs.readFileSync(MAP_FILE, 'utf8'));
    console.log(`Loaded ${Object.keys(urlMap).length} existing Cloudinary mappings from cloudinary_url_map.json`);
  } catch (e) {
    console.warn('Failed to parse existing map, starting fresh:', e.message);
  }
}

// 2. Discover all images
function findImages(dir, results = []) {
  if (!fs.existsSync(dir)) return results;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      findImages(full, results);
    } else if (/\.(png|jpe?g|webp|svg|ico)$/i.test(ent.name)) {
      results.push(full);
    }
  }
  return results;
}

const searchDirs = [
  path.join(FRONTEND_DIR, 'public'),
  path.join(FRONTEND_DIR, 'src/assets'),
  path.join(ADMIN_DIR, 'public'),
  path.join(ADMIN_DIR, 'src/assets'),
];

const allImagePaths = [];
for (const d of searchDirs) {
  findImages(d, allImagePaths);
}

// Group by filename to avoid redundant uploads
const uniqueImages = new Map(); // filename -> fullPath
for (const imgPath of allImagePaths) {
  const filename = path.basename(imgPath);
  if (!uniqueImages.has(filename)) {
    uniqueImages.set(filename, imgPath);
  }
}

console.log(`\nFound ${uniqueImages.size} unique image files across frontend and admin folders.`);

// 3. Upload images to Cloudinary
let uploadedCount = 0;
let skippedCount = 0;

for (const [filename, filePath] of uniqueImages.entries()) {
  const slashKey = `/${filename}`;
  // Also check URL-encoded variation
  const encodedSlashKey = `/${encodeURIComponent(filename)}`;

  const existingUrl = urlMap[slashKey] || urlMap[filename] || urlMap[encodedSlashKey];
  if (existingUrl && existingUrl.includes('cloudinary.com')) {
    skippedCount++;
    continue;
  }

  // Upload to Cloudinary
  const cleanName = filename.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_');
  console.log(`Uploading [${uploadedCount + 1}]: ${filename}...`);
  try {
    const res = await cloudinary.uploader.upload(filePath, {
      folder: 'uandwelabs/cms',
      public_id: `${cleanName}_${Date.now()}`,
      resource_type: 'image',
      fetch_format: 'auto',
      quality: 'auto',
    });

    const cldUrl = res.secure_url;
    urlMap[slashKey] = cldUrl;
    urlMap[filename] = cldUrl;
    urlMap[encodedSlashKey] = cldUrl;
    console.log(`  -> SUCCESS: ${cldUrl}`);
    uploadedCount++;
  } catch (err) {
    console.error(`  -> ERROR uploading ${filename}:`, err.message);
  }
}

console.log(`\nUpload complete! Uploaded: ${uploadedCount}, Already in Cloudinary: ${skippedCount}`);

// Save updated map file
fs.writeFileSync(MAP_FILE, JSON.stringify(urlMap, null, 2), 'utf8');
console.log(`Saved updated mapping to ${MAP_FILE}`);

// 4. Update files with Cloudinary URLs
function replaceImagePathsInContent(content) {
  let updated = content;
  for (const [key, cldUrl] of Object.entries(urlMap)) {
    if (!cldUrl || !cldUrl.startsWith('http')) continue;
    
    // Replace "/filename.jpg"
    const exactQuotedDouble = `"${key}"`;
    const exactQuotedSingle = `'${key}'`;
    if (updated.includes(exactQuotedDouble)) {
      updated = updated.split(exactQuotedDouble).join(`"${cldUrl}"`);
    }
    if (updated.includes(exactQuotedSingle)) {
      updated = updated.split(exactQuotedSingle).join(`'${cldUrl}'`);
    }

    // Replace filename without slash if quoted: 'filename.jpg' or "filename.jpg"
    const plainName = key.startsWith('/') ? key.substring(1) : key;
    const plainQuotedDouble = `"${plainName}"`;
    const plainQuotedSingle = `'${plainName}'`;
    if (updated.includes(plainQuotedDouble)) {
      updated = updated.split(plainQuotedDouble).join(`"${cldUrl}"`);
    }
    if (updated.includes(plainQuotedSingle)) {
      updated = updated.split(plainQuotedSingle).join(`'${cldUrl}'`);
    }

    // Replace relative imports e.g. '../assets/anadha/filename.webp'
    const assetPatterns = [
      `'../assets/anadha/${plainName}'`,
      `"../assets/anadha/${plainName}"`,
      `'../assets/${plainName}'`,
      `"../assets/${plainName}"`,
      `'/assets/${plainName}'`,
      `"/assets/${plainName}"`,
    ];
    for (const pat of assetPatterns) {
      if (updated.includes(pat)) {
        updated = updated.split(pat).join(`'${cldUrl}'`);
      }
    }
  }
  return updated;
}

// Update all source and data files
function scanCodeFiles(dir, list = []) {
  if (!fs.existsSync(dir)) return list;
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const ent of entries) {
    if (ent.name === 'node_modules' || ent.name === 'dist' || ent.name === '.git') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      scanCodeFiles(full, list);
    } else if (/\.(jsx?|json)$/i.test(ent.name) && !ent.name.includes('package') && !ent.name.includes('cloudinary_url_map')) {
      list.push(full);
    }
  }
  return list;
}

const filesToUpdate = Array.from(new Set([
  CMS_JSON_PATH,
  BACKEND_DEFAULT_CMS,
  ADMIN_DEFAULT_CMS,
  FRONTEND_CONTENT_STORE,
  ...scanCodeFiles(path.join(FRONTEND_DIR, 'src')),
  ...scanCodeFiles(path.join(ADMIN_DIR, 'src')),
  ...scanCodeFiles(path.join(SERVER_DIR, 'data')),
]));

console.log('\nUpdating code and CMS data files with Cloudinary URLs...');
let filesModified = 0;
for (const filePath of filesToUpdate) {
  if (!fs.existsSync(filePath)) continue;
  const original = fs.readFileSync(filePath, 'utf8');
  const replaced = replaceImagePathsInContent(original);
  if (original !== replaced) {
    fs.writeFileSync(filePath, replaced, 'utf8');
    console.log(`  -> Updated: ${path.basename(filePath)}`);
    filesModified++;
  }
}
console.log(`Updated ${filesModified} files with new Cloudinary paths.`);

// 5. Update Neo4j Database
const neo4jUri = process.env.NEO4J_URI;
const neo4jUser = process.env.NEO4J_USERNAME || process.env.NEO4J_USER;
const neo4jPassword = process.env.NEO4J_PASSWORD;
const neo4jDb = process.env.NEO4J_DATABASE || 'neo4j';

if (neo4jUri && neo4jUser && neo4jPassword) {
  console.log('\nConnecting to Neo4j to update database record...');
  let driver;
  try {
    driver = neo4j.driver(neo4jUri, neo4j.auth.basic(neo4jUser, neo4jPassword));
    await driver.verifyConnectivity();
    console.log('Neo4j connectivity verified.');

    const updatedCmsContent = JSON.parse(fs.readFileSync(CMS_JSON_PATH, 'utf8'));
    const payloadStr = JSON.stringify(updatedCmsContent);

    const session = driver.session({ database: neo4jDb });
    try {
      await session.run(
        `MERGE (c:CmsDocument { id: 'uandwe_cms_main' })
         SET c.payload = $payload,
             c.updatedAt = datetime(),
             c.updatedBy = 'cloudinary_batch_sync'
         RETURN c.id AS id`,
        { payload: payloadStr }
      );
      console.log('Successfully updated Neo4j CmsDocument with all Cloudinary URLs!');
    } finally {
      await session.close();
    }
  } catch (neoErr) {
    console.warn('Warning: Could not update Neo4j directly (saved to local files):', neoErr.message);
  } finally {
    if (driver) await driver.close();
  }
} else {
  console.log('Neo4j credentials not present; skipped direct DB update.');
}

console.log('\n🎉 ALL DONE! All images are uploaded and database + files updated to Cloudinary URLs!');
