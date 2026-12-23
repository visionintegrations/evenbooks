import { Transformer } from '../../Transformer/Transformer';
import { effectiveRolePermissions } from '../../ob/Permissions/PredefinedRoles';

export class RoleTransformer extends Transformer {
  /**
   * Include these attributes to sale invoice object.
   * @returns {Array}
   */
  public includeAttributes = (): string[] => {
    return ['name', 'description', 'permissions'];
  };

  /**
   * Retrieves the localized role name if is predefined or stored name.
   * @param role
   * @returns {string}
   */
  public name(role) {
    return role.predefined ? this.context.i18n.t(role.name) : role.name;
  }

  /**
   * Retrieves what the role may do, also for the roles defined in code.
   * @param role
   */
  public permissions(role) {
    return effectiveRolePermissions(role);
  }

  /**
   * Retrieves the localized role description if is predefined or stored description.
   * @param role
   * @returns {string}
   */
  public description(role) {
    return role.predefined
      ? this.context.i18n.t(role.description)
      : role.description;
  }
}
