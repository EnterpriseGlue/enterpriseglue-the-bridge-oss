package io.enterpriseglue.locks;

import jakarta.ws.rs.ForbiddenException;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.NotFoundException;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.ServiceUnavailableException;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.Response;
import jakarta.ws.rs.core.UriInfo;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import org.camunda.bpm.engine.impl.persistence.entity.AcquirableJobEntity;
import org.camunda.bpm.engine.rest.impl.DefaultProcessEngineRestServiceImpl;
import org.camunda.bpm.engine.rest.util.EngineUtil;
import org.glassfish.jersey.server.ResourceConfig;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.jersey.ResourceConfigCustomizer;

/** Read-only projection of the caller's authorized job query. No executor commands. */
@AutoConfiguration
public class JobLocksExtension implements ResourceConfigCustomizer {
    @Override
    public void customize(ResourceConfig config) {
        if (config.isRegistered(DefaultProcessEngineRestServiceImpl.class)) {
            config.register(DefaultResource.class);
            config.register(NamedResource.class);
        }
    }

    @Path("enterpriseglue/job-locks/v1")
    public static class DefaultResource {
        @GET
        @Produces(MediaType.APPLICATION_JSON)
        public Response snapshot(@Context UriInfo uri) throws NoSuchAlgorithmException {
            var name = uri.getPathParameters().getFirst("engine");
            var engine = EngineUtil.lookupProcessEngine(name);
            if (engine == null || (name != null && !name.equals(engine.getName()))) {
                throw new NotFoundException();
            }
            if (!engine.getProcessEngineConfiguration().isAuthorizationEnabled()
                    || engine.getIdentityService().getCurrentAuthentication() == null) {
                throw new ForbiddenException();
            }

            // The public Job interface omits both lock fields. Inspect only
            // entities already returned through the authorized public query.
            var jobs = engine.getManagementService().createJobQuery().listPage(0, 501);
            if (jobs.size() > 500) throw new ServiceUnavailableException();
            var rows = new ArrayList<Map<String, Object>>();
            var sha = MessageDigest.getInstance("SHA-256");
            for (var job : jobs) {
                if (job.getBatchId() != null || job.getProcessDefinitionId() == null
                        || job.getProcessInstanceId() == null) continue;
                if (!(job instanceof AcquirableJobEntity entity)) throw new ServiceUnavailableException();
                var owner = entity.getLockOwner();
                var expiry = entity.getLockExpirationTime();
                var row = new HashMap<String, Object>();
                row.put("id", job.getId());
                row.put("locked", owner != null);
                if (owner != null && !owner.isBlank() && expiry != null) {
                    // Bind the opaque token to this job and acquisition. Never
                    // expose executor identities or a cross-job owner identifier.
                    var input = job.getId() + "\0" + owner + "\0" + expiry.getTime();
                    row.put("token", HexFormat.of().formatHex(sha.digest(input.getBytes(StandardCharsets.UTF_8))));
                    row.put("expiresAt", expiry.getTime());
                } else if (owner != null || expiry != null) {
                    throw new ServiceUnavailableException();
                }
                rows.add(row);
            }
            return Response.ok(Map.of("version", 1, "jobs", rows))
                    .header("Cache-Control", "no-store").build();
        }
    }

    @Path("engine/{engine}/enterpriseglue/job-locks/v1")
    public static class NamedResource extends DefaultResource {}
}
