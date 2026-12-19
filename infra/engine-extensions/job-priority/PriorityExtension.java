package io.enterpriseglue.priority;

import jakarta.ws.rs.BadRequestException;
import jakarta.ws.rs.Consumes;
import jakarta.ws.rs.ForbiddenException;
import jakarta.ws.rs.GET;
import jakarta.ws.rs.NotFoundException;
import jakarta.ws.rs.PUT;
import jakarta.ws.rs.Path;
import jakarta.ws.rs.PathParam;
import jakarta.ws.rs.Produces;
import jakarta.ws.rs.core.Context;
import jakarta.ws.rs.core.MediaType;
import jakarta.ws.rs.core.UriInfo;
import org.camunda.bpm.engine.rest.impl.DefaultProcessEngineRestServiceImpl;
import org.camunda.bpm.engine.rest.util.EngineUtil;
import org.glassfish.jersey.server.ResourceConfig;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.jersey.ResourceConfigCustomizer;

/** Reuse the Run distribution's REST authentication and engine selection. */
@AutoConfiguration
public class PriorityExtension implements ResourceConfigCustomizer {
    @Override
    public void customize(ResourceConfig config) {
        if (config.isRegistered(DefaultProcessEngineRestServiceImpl.class)) {
            config.register(DefaultResource.class);
            config.register(NamedResource.class);
        }
    }

    @Path("enterpriseglue/job-priority/v1")
    public static class DefaultResource {
        @GET
        @Produces(MediaType.APPLICATION_JSON)
        public String capability() {
            return "{\"futureOnlyPriority\":1}";
        }

        // Accept a single safe integer. This endpoint cannot clear or cascade.
        @PUT
        @Path("{id}")
        @Consumes(MediaType.APPLICATION_JSON)
        public void set(@Context UriInfo uri, @PathParam("id") String id, String json) {
            if (json == null || !json.matches("-?(0|[1-9][0-9]{0,15})")) {
                throw new BadRequestException();
            }
            long priority = Long.parseLong(json);
            if (Math.abs(priority) > 9007199254740991L) {
                throw new BadRequestException();
            }
            var name = uri.getPathParameters().getFirst("engine");
            var engine = EngineUtil.lookupProcessEngine(name);
            if (engine == null || (name != null && !name.equals(engine.getName()))) {
                throw new NotFoundException();
            }
            if (engine.getProcessEngineConfiguration().isAuthorizationEnabled()
                    && engine.getIdentityService().getCurrentAuthentication() == null) {
                throw new ForbiddenException();
            }
            var service = engine.getManagementService();
            var target = service.createJobDefinitionQuery().jobDefinitionId(id).singleResult();
            if (target == null || target.getProcessDefinitionId() == null) {
                throw new NotFoundException();
            }
            // Both tested engines ignore false in the three-argument overload.
            service.setOverridingJobPriorityForJobDefinition(id, priority);
        }
    }

    @Path("engine/{engine}/enterpriseglue/job-priority/v1")
    public static class NamedResource extends DefaultResource {}
}
