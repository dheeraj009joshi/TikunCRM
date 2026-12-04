"""
Azure Blob Storage Service - For storing call recordings
"""
import asyncio
import logging
from datetime import datetime, timedelta
from typing import Optional, BinaryIO, Tuple
from uuid import UUID

from app.core.config import settings

logger = logging.getLogger(__name__)


class AzureStorageService:
    """
    Service for uploading and managing call recordings in Azure Blob Storage.
    
    Usage:
        storage = AzureStorageService()
        url = await storage.upload_recording(recording_data, "call_123.wav")
        secure_url = storage.get_secure_url("call_123.wav", expiry_hours=24)
    """
    
    def __init__(self):
        self._blob_service_client = None
        self._container_client = None
        self._stips_container_client = None
        self._whatsapp_container_client = None
    
    @property
    def is_configured(self) -> bool:
        """Check if Azure Storage is properly configured"""
        return settings.is_azure_storage_configured
    
    def _get_blob_service_client(self):
        """Get or create Azure Blob Service client"""
        if self._blob_service_client is None:
            try:
                from azure.storage.blob import BlobServiceClient
                self._blob_service_client = BlobServiceClient.from_connection_string(
                    settings.azure_storage_connection_string
                )
            except ImportError:
                logger.error("azure-storage-blob package not installed. Run: pip install azure-storage-blob")
                raise
        return self._blob_service_client
    
    def _get_container_client(self):
        """Get container client (assumes container exists; use _ensure_call_recordings_container for first-time setup)."""
        if self._container_client is None:
            service = self._get_blob_service_client()
            self._container_client = service.get_container_client(settings.azure_storage_container)
        return self._container_client

    async def _ensure_call_recordings_container(self) -> None:
        """
        Ensure the call-recordings container exists. Runs blocking Azure SDK calls in a thread
        so the async event loop is not blocked (avoids server freeze/crash on slow Azure).
        """
        if self._container_client is not None:
            return
        service = self._get_blob_service_client()
        self._container_client = service.get_container_client(settings.azure_storage_container)

        def _check_and_create() -> None:
            try:
                self._container_client.get_container_properties()
            except Exception:
                logger.info(f"Creating container: {settings.azure_storage_container}")
                self._container_client.create_container()

        await asyncio.to_thread(_check_and_create)

    def _get_stips_container_client(self):
        """Get Stips container client (use _ensure_stips_container before first use in async code)."""
        if self._stips_container_client is None and settings.is_azure_stips_configured:
            service = self._get_blob_service_client()
            self._stips_container_client = service.get_container_client(settings.azure_storage_container_stips)
        return self._stips_container_client

    async def _ensure_stips_container(self) -> None:
        """Ensure the Stips container exists. Runs blocking Azure calls in a thread."""
        if not settings.is_azure_stips_configured:
            return
        if self._stips_container_client is not None:
            return
        service = self._get_blob_service_client()
        self._stips_container_client = service.get_container_client(settings.azure_storage_container_stips)

        def _check_and_create() -> None:
            try:
                self._stips_container_client.get_container_properties()
            except Exception:
                logger.info(f"Creating container: {settings.azure_storage_container_stips}")
                self._stips_container_client.create_container()

        await asyncio.to_thread(_check_and_create)
    
    async def upload_recording(
        self,
        recording_data: bytes,
        filename: str,
        content_type: str = "audio/wav",
        metadata: Optional[dict] = None
    ) -> str:
        """
        Upload a call recording to Azure Blob Storage.
        
        Args:
            recording_data: The audio file content as bytes
            filename: Name for the blob (e.g., "call_abc123.wav")
            content_type: MIME type of the file
            metadata: Optional metadata to attach to the blob
            
        Returns:
            The blob URL (not a SAS URL - use get_secure_url for that)
        """
        if not self.is_configured:
            logger.warning("Azure Storage not configured - cannot upload recording")
            return ""
        
        try:
            from azure.storage.blob import ContentSettings

            await self._ensure_call_recordings_container()
            container = self._get_container_client()
            blob_client = container.get_blob_client(filename)

            def _do_upload() -> str:
                blob_client.upload_blob(
                    recording_data,
                    overwrite=True,
                    content_settings=ContentSettings(content_type=content_type),
                    metadata=metadata or {}
                )
                return blob_client.url

            url = await asyncio.to_thread(_do_upload)
            logger.info(f"Uploaded recording to Azure: {filename}")
            return url
            
        except Exception as e:
            logger.error(f"Failed to upload recording to Azure: {e}")
            raise
    
    async def upload_recording_from_url(
        self,
        source_url: str,
        filename: str,
        auth: Optional[tuple] = None,
        metadata: Optional[dict] = None
    ) -> str:
        """
        Download a recording from a URL and upload to Azure.
        Used for fetching Twilio recordings.
        
        Args:
            source_url: URL to download the recording from
            filename: Name for the blob
            auth: Optional (username, password) tuple for basic auth
            metadata: Optional metadata
            
        Returns:
            The Azure blob URL
        """
        if not self.is_configured:
            logger.warning("Azure Storage not configured - cannot upload recording")
            return ""
        
        try:
            import httpx
            
            # Download the recording from Twilio
            async with httpx.AsyncClient() as client:
                if auth:
                    response = await client.get(source_url, auth=auth, follow_redirects=True)
                else:
                    response = await client.get(source_url, follow_redirects=True)
                response.raise_for_status()
                recording_data = response.content
            
            # Determine content type
            content_type = response.headers.get("content-type", "audio/wav")
            
            # Upload to Azure
            return await self.upload_recording(
                recording_data,
                filename,
                content_type=content_type,
                metadata=metadata
            )
            
        except Exception as e:
            logger.error(f"Failed to download and upload recording: {e}")
            raise
    
    def get_secure_url(
        self,
        blob_name: str,
        expiry_hours: int = 24
    ) -> str:
        """
        Generate a SAS URL for secure, time-limited access to a recording.
        
        Args:
            blob_name: Name of the blob
            expiry_hours: How many hours the URL should be valid
            
        Returns:
            SAS URL for the blob
        """
        if not self.is_configured:
            logger.warning("Azure Storage not configured")
            return ""
        
        try:
            from azure.storage.blob import generate_blob_sas, BlobSasPermissions
            from datetime import timezone
            
            # Parse account info from connection string
            connection_parts = dict(
                part.split("=", 1) 
                for part in settings.azure_storage_connection_string.split(";") 
                if "=" in part
            )
            account_name = connection_parts.get("AccountName", "")
            account_key = connection_parts.get("AccountKey", "")
            
            if not account_name or not account_key:
                logger.error("Could not parse Azure Storage account info from connection string")
                return ""
            
            # Generate SAS token with clock skew tolerance (start 5 min ago)
            now = datetime.now(timezone.utc)
            sas_token = generate_blob_sas(
                account_name=account_name,
                container_name=settings.azure_storage_container,
                blob_name=blob_name,
                account_key=account_key,
                permission=BlobSasPermissions(read=True),
                start=now - timedelta(minutes=5),
                expiry=now + timedelta(hours=expiry_hours)
            )
            
            # Build full URL
            blob_url = f"https://{account_name}.blob.core.windows.net/{settings.azure_storage_container}/{blob_name}?{sas_token}"
            
            return blob_url
            
        except Exception as e:
            logger.error(f"Failed to generate SAS URL: {e}")
            return ""
    
    async def delete_recording(self, blob_name: str) -> bool:
        """
        Delete a recording from Azure Blob Storage.
        
        Args:
            blob_name: Name of the blob to delete
            
        Returns:
            True if deleted successfully
        """
        if not self.is_configured:
            logger.warning("Azure Storage not configured")
            return False
        
        try:
            container = self._get_container_client()
            blob_client = container.get_blob_client(blob_name)
            blob_client.delete_blob()
            logger.info(f"Deleted recording from Azure: {blob_name}")
            return True
            
        except Exception as e:
            logger.error(f"Failed to delete recording: {e}")
            return False
    
    async def list_recordings(
        self,
        prefix: Optional[str] = None,
        max_results: int = 100
    ) -> list:
        """
        List recordings in the container.
        
        Args:
            prefix: Optional prefix to filter blobs
            max_results: Maximum number of results
            
        Returns:
            List of blob names
        """
        if not self.is_configured:
            return []
        
        try:
            container = self._get_container_client()
            blobs = container.list_blobs(name_starts_with=prefix)
            
            results = []
            for blob in blobs:
                if len(results) >= max_results:
                    break
                results.append({
                    "name": blob.name,
                    "size": blob.size,
                    "created": blob.creation_time,
                    "content_type": blob.content_settings.content_type if blob.content_settings else None
                })
            
            return results
            
        except Exception as e:
            logger.error(f"Failed to list recordings: {e}")
            return []


    async def upload_stip_document(
        self,
        blob_path: str,
        data: bytes,
        content_type: str,
    ) -> str:
        """
        Upload a Stips document to Azure Blob Storage (lead/customer documents container).
        blob_path: e.g. customers/{customer_id}/{category_id}/{uuid}_{filename} or leads/{lead_id}/...
        """
        if not settings.is_azure_stips_configured:
            logger.warning("Azure Stips storage not configured")
            return ""
        try:
            from azure.storage.blob import ContentSettings
            await self._ensure_stips_container()
            container = self._get_stips_container_client()
            if container is None:
                return ""
            blob_client = container.get_blob_client(blob_path)

            def _do_upload() -> str:
                blob_client.upload_blob(
                    data,
                    overwrite=True,
                    content_settings=ContentSettings(content_type=content_type),
                )
                return blob_client.url

            url = await asyncio.to_thread(_do_upload)
            logger.info(f"Uploaded stip document: {blob_path}")
            return url
        except Exception as e:
            logger.error(f"Failed to upload stip document: {e}")
            raise

    def get_stip_document_secure_url(self, blob_path: str, expiry_hours: int = 24000) -> str:
        """Generate a SAS URL for viewing a Stips document (default ~1000 days)."""
        if not settings.is_azure_stips_configured:
            return ""
        try:
            from azure.storage.blob import generate_blob_sas, BlobSasPermissions
            from datetime import timezone
            connection_parts = dict(
                part.split("=", 1)
                for part in settings.azure_storage_connection_string.split(";")
                if "=" in part
            )
            account_name = connection_parts.get("AccountName", "")
            account_key = connection_parts.get("AccountKey", "")
            if not account_name or not account_key:
                return ""
            # Generate SAS token with clock skew tolerance (start 5 min ago)
            now = datetime.now(timezone.utc)
            sas_token = generate_blob_sas(
                account_name=account_name,
                container_name=settings.azure_storage_container_stips,
                blob_name=blob_path,
                account_key=account_key,
                permission=BlobSasPermissions(read=True),
                start=now - timedelta(minutes=5),
                expiry=now + timedelta(hours=expiry_hours)
            )
            return f"https://{account_name}.blob.core.windows.net/{settings.azure_storage_container_stips}/{blob_path}?{sas_token}"
        except Exception as e:
            logger.error(f"Failed to generate Stips SAS URL: {e}")
            return ""

    def download_stip_document(self, blob_path: str) -> Tuple[bytes, Optional[str]]:
        """
        Download a Stips document from Azure. Returns (content_bytes, content_type or None).
        """
        if not settings.is_azure_stips_configured:
            return b"", None
        try:
            container = self._get_stips_container_client()
            if container is None:
                return b"", None
            blob_client = container.get_blob_client(blob_path)
            stream = blob_client.download_blob()
            content = stream.readall()
            props = blob_client.get_blob_properties()
            content_type = getattr(props, "content_settings", None) and getattr(
                props.content_settings, "content_type", None
            )
            return content, content_type
        except Exception as e:
            logger.error(f"Failed to download stip document {blob_path}: {e}")
            return b"", None

    async def delete_stip_document(self, blob_path: str) -> bool:
        """Delete a Stips document from Azure."""
        if not settings.is_azure_stips_configured:
            return False
        try:
            container = self._get_stips_container_client()
            if container is None:
                return False
            blob_client = container.get_blob_client(blob_path)
            blob_client.delete_blob()
            logger.info(f"Deleted stip document: {blob_path}")
            return True
        except Exception as e:
            logger.error(f"Failed to delete stip document: {e}")
            return False

    # ========== WhatsApp Media Methods ==========

    @property
    def is_whatsapp_media_configured(self) -> bool:
        """Check if Azure Storage is configured for WhatsApp media"""
        return bool(settings.azure_storage_connection_string and settings.azure_storage_container_whatsapp)

    def _get_whatsapp_container_client(self):
        """Get WhatsApp media container client."""
        if self._whatsapp_container_client is None and self.is_whatsapp_media_configured:
            service = self._get_blob_service_client()
            self._whatsapp_container_client = service.get_container_client(settings.azure_storage_container_whatsapp)
        return self._whatsapp_container_client

    async def _ensure_whatsapp_container(self) -> None:
        """Ensure the WhatsApp media container exists."""
        if not self.is_whatsapp_media_configured:
            return
        if self._whatsapp_container_client is not None:
            return
        service = self._get_blob_service_client()
        self._whatsapp_container_client = service.get_container_client(settings.azure_storage_container_whatsapp)

        def _check_and_create() -> None:
            try:
                self._whatsapp_container_client.get_container_properties()
            except Exception:
                logger.info(f"Creating container: {settings.azure_storage_container_whatsapp}")
                self._whatsapp_container_client.create_container(public_access="blob")

        await asyncio.to_thread(_check_and_create)

    async def upload_whatsapp_media(
        self,
        data: bytes,
        filename: str,
        content_type: str,
        dealership_id: Optional[UUID] = None,
    ) -> str:
        """
        Upload WhatsApp media to Azure Blob Storage.
        Returns the public URL that Twilio can access for sending.
        
        Args:
            data: File content as bytes
            filename: Original filename
            content_type: MIME type
            dealership_id: Optional dealership for organizing
            
        Returns:
            Public URL for the uploaded media
        """
        if not self.is_whatsapp_media_configured:
            logger.warning("Azure WhatsApp media storage not configured")
            return ""
        try:
            from azure.storage.blob import ContentSettings
            import uuid as uuid_mod

            await self._ensure_whatsapp_container()
            container = self._get_whatsapp_container_client()
            if container is None:
                return ""

            # Create unique blob path
            unique_id = uuid_mod.uuid4().hex[:12]
            safe_filename = "".join(c if c.isalnum() or c in ".-_" else "_" for c in filename)
            if dealership_id:
                blob_path = f"{dealership_id}/{unique_id}_{safe_filename}"
            else:
                blob_path = f"general/{unique_id}_{safe_filename}"

            blob_client = container.get_blob_client(blob_path)

            def _do_upload() -> str:
                blob_client.upload_blob(
                    data,
                    overwrite=True,
                    content_settings=ContentSettings(content_type=content_type),
                )
                return blob_client.url

            url = await asyncio.to_thread(_do_upload)
            logger.info(f"Uploaded WhatsApp media: {blob_path}")
            return url
        except Exception as e:
            logger.error(f"Failed to upload WhatsApp media: {e}")
            raise

    async def upload_campaign_video(
        self,
        data: bytes,
        filename: str,
        content_type: str,
        campaign_mapping_id: UUID,
    ) -> str:
        """Upload a campaign change-log video to Azure Blob Storage and return its public URL."""
        if not self.is_whatsapp_media_configured:
            logger.warning("Azure media storage not configured")
            return ""
        try:
            from azure.storage.blob import ContentSettings
            import uuid as uuid_mod

            await self._ensure_whatsapp_container()
            container = self._get_whatsapp_container_client()
            if container is None:
                return ""

            unique_id = uuid_mod.uuid4().hex[:12]
            safe_filename = "".join(c if c.isalnum() or c in ".-_" else "_" for c in filename) or "video.mp4"
            blob_path = f"campaign-changes/{campaign_mapping_id}/{unique_id}_{safe_filename}"
            blob_client = container.get_blob_client(blob_path)

            def _do_upload() -> str:
                blob_client.upload_blob(
                    data,
                    overwrite=True,
                    content_settings=ContentSettings(content_type=content_type),
                )
                return blob_client.url

            url = await asyncio.to_thread(_do_upload)
            logger.info(f"Uploaded campaign change video: {blob_path}")
            return url
        except Exception as e:
            logger.error(f"Failed to upload campaign change video: {e}")
            raise

    async def upload_campaign_video_file(
        self,
        file_path: str,
        filename: str,
        content_type: str,
        campaign_mapping_id: UUID,
    ) -> str:
        """Stream a local video file to Azure Blob Storage using parallel chunked upload."""
        if not self.is_whatsapp_media_configured:
            logger.warning("Azure media storage not configured")
            return ""
        try:
            from azure.storage.blob import ContentSettings
            import uuid as uuid_mod

            await self._ensure_whatsapp_container()
            container = self._get_whatsapp_container_client()
            if container is None:
                return ""

            unique_id = uuid_mod.uuid4().hex[:12]
            safe_filename = "".join(c if c.isalnum() or c in ".-_" else "_" for c in filename) or "video.mp4"
            blob_path = f"campaign-changes/{campaign_mapping_id}/{unique_id}_{safe_filename}"
            blob_client = container.get_blob_client(blob_path)

            def _do_upload() -> str:
                with open(file_path, "rb") as stream:
                    blob_client.upload_blob(
                        stream,
                        overwrite=True,
                        max_concurrency=4,
                        content_settings=ContentSettings(content_type=content_type),
                    )
                return blob_client.url

            url = await asyncio.to_thread(_do_upload)
            logger.info(f"Streamed campaign change video to Azure: {blob_path}")
            return url
        except Exception as e:
            logger.error(f"Failed to stream campaign change video to Azure: {e}")
            raise

    async def mirror_video_url_to_azure(
        self,
        source_url: str,
        campaign_mapping_id: UUID,
        max_bytes: int = 150 * 1024 * 1024,
    ) -> Optional[str]:
        """
        Download a video from an external URL (direct MP4/MOV/WebM, Google Drive file,
        Dropbox, etc.) and store it permanently in Azure Blob Storage.
        Returns the Azure Blob URL on success, or None if the URL is not a directly
        downloadable video (e.g. folder link, private page, HTML page).
        """
        if not self.is_whatsapp_media_configured or not source_url:
            return None
        if ".blob.core.windows.net/" in source_url.lower():
            return source_url

        import os
        import re
        import tempfile
        import httpx

        download_url = source_url.strip()
        filename = "campaign-video.mp4"

        # Convert Google Drive file links -> direct download link
        gdrive_match = re.search(r"drive\.google\.com/file/d/([a-zA-Z0-9_-]+)", download_url)
        if not gdrive_match:
            gdrive_match = re.search(r"drive\.google\.com/open\?id=([a-zA-Z0-9_-]+)", download_url)
        if gdrive_match:
            file_id = gdrive_match.group(1)
            download_url = f"https://drive.usercontent.google.com/download?id={file_id}&export=download&confirm=t"
            filename = f"gdrive_{file_id[:12]}.mp4"
        elif "dropbox.com/" in download_url.lower():
            if "dl=0" in download_url:
                download_url = download_url.replace("dl=0", "dl=1")
            elif "dl=1" not in download_url:
                sep = "&" if "?" in download_url else "?"
                download_url = f"{download_url}{sep}dl=1"

        tmp_path: Optional[str] = None
        try:
            async with httpx.AsyncClient(
                follow_redirects=True,
                timeout=httpx.Timeout(connect=15.0, read=180.0, write=30.0, pool=15.0),
                headers={"User-Agent": "TikunCRM-VideoSync/1.0"},
            ) as client:
                async with client.stream("GET", download_url) as resp:
                    if resp.status_code >= 400:
                        logger.info(f"Video URL mirror skipped (HTTP {resp.status_code}): {source_url[:100]}")
                        return None

                    ct = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                    # Reject HTML/text pages (e.g. Google Drive folder, login wall, YouTube page)
                    if ct.startswith("text/") or "html" in ct or "json" in ct:
                        logger.info(f"Video URL mirror skipped (non-video content-type '{ct}'): {source_url[:100]}")
                        return None

                    # Infer filename from Content-Disposition or URL path
                    cd = resp.headers.get("content-disposition") or ""
                    fn_match = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";\r\n]+)"?', cd)
                    if fn_match:
                        filename = fn_match.group(1).strip()
                    else:
                        path_part = download_url.split("?")[0].rstrip("/").split("/")[-1]
                        if "." in path_part and len(path_part) <= 120:
                            filename = path_part

                    ext = os.path.splitext(filename)[1].lower()
                    if not ct.startswith("video/"):
                        ext_map = {
                            ".mp4": "video/mp4",
                            ".mov": "video/quicktime",
                            ".webm": "video/webm",
                            ".m4v": "video/x-m4v",
                            ".ogg": "video/ogg",
                            ".3gp": "video/3gpp",
                        }
                        ct = ext_map.get(ext, "video/mp4")

                    fd, tmp_path = tempfile.mkstemp(prefix="campaign_vid_", suffix=ext or ".mp4")
                    total_bytes = 0
                    with os.fdopen(fd, "wb") as out_f:
                        async for chunk in resp.aiter_bytes(chunk_size=1024 * 1024):
                            total_bytes += len(chunk)
                            if total_bytes > max_bytes:
                                logger.warning(f"Video URL exceeds {max_bytes} bytes limit; skipping mirror")
                                return None
                            out_f.write(chunk)

                    if total_bytes < 1024:
                        return None

            azure_url = await self.upload_campaign_video_file(
                file_path=tmp_path,
                filename=filename,
                content_type=ct,
                campaign_mapping_id=campaign_mapping_id,
            )
            return azure_url or None
        except Exception as e:
            logger.warning(f"Background video URL mirror failed for {source_url[:100]}: {e}")
            return None
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

    def get_whatsapp_media_secure_url(self, blob_path: str, expiry_hours: int = 24) -> str:
        """Generate a SAS URL for WhatsApp media (for private container access)."""
        if not self.is_whatsapp_media_configured:
            return ""
        try:
            from azure.storage.blob import generate_blob_sas, BlobSasPermissions
            from datetime import timezone

            connection_parts = dict(
                part.split("=", 1)
                for part in settings.azure_storage_connection_string.split(";")
                if "=" in part
            )
            account_name = connection_parts.get("AccountName", "")
            account_key = connection_parts.get("AccountKey", "")
            if not account_name or not account_key:
                return ""

            now = datetime.now(timezone.utc)
            sas_token = generate_blob_sas(
                account_name=account_name,
                container_name=settings.azure_storage_container_whatsapp,
                blob_name=blob_path,
                account_key=account_key,
                permission=BlobSasPermissions(read=True),
                start=now - timedelta(minutes=5),
                expiry=now + timedelta(hours=expiry_hours)
            )
            return f"https://{account_name}.blob.core.windows.net/{settings.azure_storage_container_whatsapp}/{blob_path}?{sas_token}"
        except Exception as e:
            logger.error(f"Failed to generate WhatsApp media SAS URL: {e}")
            return ""

    # ========== Activity Timeline Photo Methods ==========

    async def upload_timeline_image(
        self,
        lead_id: UUID,
        data: bytes,
        filename: str,
        content_type: str,
    ) -> str:
        """
        Upload an activity timeline photo to Azure Blob Storage (lead-stips container).
        Returns the blob_path (sign with get_timeline_image_url for browser display).
        """
        if not settings.is_azure_stips_configured:
            raise RuntimeError("Azure Storage is not configured for file uploads")
        from azure.storage.blob import ContentSettings
        import uuid as uuid_mod

        await self._ensure_stips_container()
        container = self._get_stips_container_client()
        if container is None:
            raise RuntimeError("Azure Storage container unavailable")

        unique_id = uuid_mod.uuid4().hex[:12]
        safe_filename = "".join(c if c.isalnum() or c in ".-_" else "_" for c in (filename or "photo.jpg"))[:80]
        blob_path = f"timeline-photos/{lead_id}/{unique_id}_{safe_filename}"
        blob_client = container.get_blob_client(blob_path)

        def _do_upload() -> None:
            blob_client.upload_blob(
                data,
                overwrite=True,
                content_settings=ContentSettings(content_type=content_type),
            )

        await asyncio.to_thread(_do_upload)
        logger.info(f"Uploaded timeline photo: {blob_path}")
        return blob_path

    def get_timeline_image_url(self, blob_path: str, expiry_hours: int = 24) -> str:
        """Generate a signed read-only SAS URL for an activity timeline photo."""
        return self.get_stip_document_secure_url(blob_path, expiry_hours=expiry_hours)


# Singleton instance
azure_storage_service = AzureStorageService()
