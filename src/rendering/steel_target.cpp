#include "rendering/steel_target.h"
#include "math/conversions.h"
#include "math/random.h"
#include "physics/constants.h"
#include <cstring>
#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace btk::rendering
{
  SteelTarget::SteelTarget(float width, float height, float thickness, bool is_oval, int texture_size)
    : width_(width), height_(height), thickness_(thickness), is_oval_(is_oval), position_(0.0f, 0.0f, 0.0f), normal_(0.0f, 0.0f, -1.0f), orientation_(btk::math::Quaternion()),
      velocity_ms_(0.0f, 0.0f, 0.0f), angular_velocity_(0.0f, 0.0f, 0.0f), is_moving_(true), time_below_threshold_s_(0.0f), mass_kg_(0.0f), inertia_tensor_(0.0f, 0.0f, 0.0f),
      texture_width_(texture_size * 2), texture_height_(texture_size) // 2x width for front/back halves
  {
    // Default colors: bright red paint, gray metal
    paint_color_[0] = 255;
    paint_color_[1] = 40;
    paint_color_[2] = 40;
    metal_color_[0] = 140;
    metal_color_[1] = 140;
    metal_color_[2] = 140;

    calculateMassAndInertia();
    initializeTexture(); // Initialize texture buffer
  }

  SteelTarget::SteelTarget(float width, float height, float thickness, bool is_oval, const btk::math::Vector3D& position, const btk::math::Vector3D& normal, int texture_size)
    : width_(width), height_(height), thickness_(thickness), is_oval_(is_oval), position_(position), normal_(normal.normalized()), orientation_(btk::math::Quaternion()),
      velocity_ms_(0.0f, 0.0f, 0.0f), angular_velocity_(0.0f, 0.0f, 0.0f), is_moving_(true), time_below_threshold_s_(0.0f), mass_kg_(0.0f), inertia_tensor_(0.0f, 0.0f, 0.0f),
      texture_width_(texture_size * 2), texture_height_(texture_size) // 2x width for front/back halves
  {
    // Default colors: bright red paint, gray metal
    paint_color_[0] = 255;
    paint_color_[1] = 40;
    paint_color_[2] = 40;
    metal_color_[0] = 140;
    metal_color_[1] = 140;
    metal_color_[2] = 140;

    // Calculate orientation from normal
    btk::math::Vector3D default_normal(0.0f, 0.0f, -1.0f);
    float dot = normal_.dot(default_normal);

    if(dot < -0.9999f)
    {
      // Opposite direction: 180° rotation around Y
      btk::math::Vector3D axis(0.0f, 1.0f, 0.0f);
      orientation_ = btk::math::Quaternion::fromAxisAngle(axis, 3.14159265359f);
    }
    else if(dot < 0.9999f)
    {
      // General case
      btk::math::Vector3D axis = default_normal.cross(normal_).normalized();
      float angle = std::acos(dot);
      orientation_ = btk::math::Quaternion::fromAxisAngle(axis, angle);
    }
    // else: already aligned, identity quaternion is correct

    calculateMassAndInertia();
    initializeTexture();
  }

  void SteelTarget::addChainAnchor(const btk::math::Vector3D& local_attachment, const btk::math::Vector3D& world_fixed)
  {
    // Transform local attachment to world space
    btk::math::Vector3D world_attachment = localToWorld(local_attachment);

    // Calculate rest length as distance from world_fixed to world_attachment
    float rest_length = (world_fixed - world_attachment).magnitude();

    anchors_.emplace_back(local_attachment, world_fixed, rest_length);
  }

  void SteelTarget::setMotion(const btk::math::Vector3D& position, const btk::math::Quaternion& orientation, const btk::math::Vector3D& velocity, const btk::math::Vector3D& angular_velocity)
  {
    position_ = position;
    orientation_ = orientation;
    orientation_.normalize();
    normal_ = orientation_.rotate(btk::math::Vector3D(0.0f, 0.0f, -1.0f));
    velocity_ms_ = velocity;
    angular_velocity_ = angular_velocity;
  }

  btk::math::Vector3D SteelTarget::localToWorld(const btk::math::Vector3D& local_point) const
  {
    // Rotate the local point by the target's orientation
    btk::math::Vector3D rotated = orientation_.rotate(local_point);
    // Translate by the target's position
    return position_ + rotated;
  }

  void SteelTarget::hit(const btk::ballistics::Bullet& bullet)
  {
    btk::math::Vector3D impact_point = bullet.getPosition();
    btk::math::Vector3D velocity = bullet.getVelocity();

    // Calculate bullet momentum
    float mass = bullet.getWeight();
    btk::math::Vector3D bullet_momentum = velocity * mass;

    // Surface normal
    btk::math::Vector3D surface_normal = normal_;

    float speed = velocity.magnitude();
    if(speed < 1e-6f) return;
    btk::math::Vector3D impact_direction = velocity / speed;
    float cos_angle = impact_direction.dot(surface_normal);
    float angle_to_normal = std::acos(std::fabs(cos_angle));

    // Calculate momentum transfer ratio
    float transfer_ratio = calculateMomentumTransferRatio(angle_to_normal);

    // Apply impulse
    is_moving_ = true;
    time_below_threshold_s_ = 0.0f;
    btk::math::Vector3D impulse = bullet_momentum * transfer_ratio;
    applyImpulse(impulse, impact_point);

    // Record impact for visualization
    recordImpact(bullet);
  }

  std::optional<btk::ballistics::TrajectoryPoint> SteelTarget::intersectTrajectory(const btk::ballistics::Trajectory& trajectory) const
  {
    using btk::math::Vector3D;

    if(trajectory.isEmpty())
    {
      return std::nullopt;
    }

    // Compute downrange distance (positive meters) of the target's plate corners
    // using the same convention as TrajectoryPoint::getDistance() (distance = -Z).
    float half_width = width_ * 0.5f;
    float half_height = height_ * 0.5f;

    Vector3D corners_local[4] = {Vector3D(-half_width, -half_height, 0.0f), Vector3D(half_width, -half_height, 0.0f), Vector3D(half_width, half_height, 0.0f),
                                 Vector3D(-half_width, half_height, 0.0f)};

    float min_dist = std::numeric_limits<float>::max();
    float max_dist = std::numeric_limits<float>::lowest();

    for(const auto& c_local : corners_local)
    {
      Vector3D c_world = position_ + orientation_.rotate(c_local);
      float d = -c_world.z; // positive downrange distance
      min_dist = std::min(min_dist, d);
      max_dist = std::max(max_dist, d);
    }

    if(!(min_dist < max_dist))
    {
      return std::nullopt;
    }

    // Extract the trajectory segment that spans the target's downrange extent
    auto pt_start_opt = trajectory.atDistance(min_dist);
    auto pt_end_opt = trajectory.atDistance(max_dist);
    if(!pt_start_opt.has_value() || !pt_end_opt.has_value())
    {
      return std::nullopt;
    }

    const Vector3D& p_start = pt_start_opt->getPosition();
    const Vector3D& p_end = pt_end_opt->getPosition();

    // Get bullet radius for line break rule (bullet diameter doesn't change during flight)
    float bullet_radius = pt_start_opt->getState().getDiameter() * 0.5f;

    // Raycast this segment into the target (with line break rule)
    auto hit_opt = intersectSegment(p_start, p_end, bullet_radius);
    if(!hit_opt.has_value())
    {
      return std::nullopt;
    }

    const Vector3D& hit_point = hit_opt->point_world_;
    float hit_dist = -hit_point.z;

    // Query the trajectory state at the impact distance
    auto pt_hit_opt = trajectory.atDistance(hit_dist);
    if(!pt_hit_opt.has_value())
    {
      return std::nullopt;
    }

    // Return the trajectory point at the impact distance; caller can use its
    // Bullet state or position as needed.
    return pt_hit_opt;
  }

  std::optional<SteelTarget::RaycastHit> SteelTarget::intersectSegment(const btk::math::Vector3D& start, const btk::math::Vector3D& end, float bullet_radius) const
  {
    // Transform segment into target-local space where the plate lies in the XY
    // plane with its mid-plane at Z = 0 and finite width_/height_ extents.
    btk::math::Quaternion inv_orientation = orientation_.conjugate();

    btk::math::Vector3D start_local = inv_orientation.rotate(start - position_);
    btk::math::Vector3D end_local = inv_orientation.rotate(end - position_);
    btk::math::Vector3D dir_local = end_local - start_local;

    // If segment is nearly parallel to plate plane (local Z), treat as no hit
    constexpr float EPS = 1e-6f;
    if(std::fabs(dir_local.z) < EPS)
    {
      return std::nullopt;
    }

    // Intersect segment with plate mid-plane at z = 0
    // start_local.z + t * dir_local.z = 0  =>  t = -start_local.z / dir_local.z
    float t = -start_local.z / dir_local.z;
    if(t < 0.0f || t > 1.0f)
    {
      // Intersection with plane lies outside the segment
      return std::nullopt;
    }

    // Compute local-space intersection point
    btk::math::Vector3D hit_local = start_local + dir_local * t;

    // Check against finite plate extents in local XY
    // Line break rule: expand bounds by bullet radius
    float half_width = width_ * 0.5f + bullet_radius;
    float half_height = height_ * 0.5f + bullet_radius;

    bool inside = false;
    if(is_oval_)
    {
      // Elliptical plate: (x/a)^2 + (y/b)^2 <= 1
      // Expanded ellipse with bullet radius
      float nx = hit_local.x / half_width;
      float ny = hit_local.y / half_height;
      inside = (nx * nx + ny * ny) <= 1.0f;
    }
    else
    {
      // Rectangular plate: |x| <= half_width, |y| <= half_height
      // Expanded rectangle with bullet radius
      inside = (std::fabs(hit_local.x) <= half_width) && (std::fabs(hit_local.y) <= half_height);
    }

    if(!inside)
    {
      return std::nullopt;
    }

    // Convert intersection point and normal back to world space
    btk::math::Vector3D hit_world = position_ + orientation_.rotate(hit_local);

    // Use the current target normal for the surface normal in world space.
    // This matches the plate's facing direction used elsewhere.
    btk::math::Vector3D normal_world = normal_;

    // Distance along the original world-space segment to the impact point
    float segment_length = (end - start).magnitude();
    float distance_m = segment_length * t;

    RaycastHit result;
    result.point_world_ = hit_world;
    result.normal_world_ = normal_world;
    result.distance_m_ = distance_m;
    return result;
  }

  void SteelTarget::calculateMassAndInertia()
  {
    // Calculate area based on shape
    float area;
    if(is_oval_)
    {
      // Oval (ellipse) area
      float a = width_ / 2.0f;
      float b = height_ / 2.0f;
      area = 3.14159265359f * a * b;
    }
    else
    {
      // Rectangle area
      area = width_ * height_;
    }

    // Calculate mass from geometry
    float calculated_mass = area * thickness_ * STEEL_DENSITY;

    // Apply minimum mass for stability
    mass_kg_ = std::max(calculated_mass, MIN_MASS);

    // Calculate moment of inertia (shape is in YZ plane, centered at origin)
    // Use calculated mass for geometric properties, then scale by actual mass ratio
    float mass_ratio = (calculated_mass > 0.0f) ? (mass_kg_ / calculated_mass) : 1.0f;
    if(is_oval_)
    {
      // Oval inertia (calculated with geometric mass, then scaled)
      float a = width_ / 2.0f;
      float b = height_ / 2.0f;
      inertia_tensor_.x = 0.25f * calculated_mass * b * b * mass_ratio;
      inertia_tensor_.y = 0.25f * calculated_mass * a * a * mass_ratio;
      inertia_tensor_.z = 0.25f * calculated_mass * (a * a + b * b) * mass_ratio;
    }
    else
    {
      // Rectangle inertia (calculated with geometric mass, then scaled)
      inertia_tensor_.x = calculated_mass * height_ * height_ / 12.0f * mass_ratio;
      inertia_tensor_.y = calculated_mass * width_ * width_ / 12.0f * mass_ratio;
      inertia_tensor_.z = calculated_mass * (width_ * width_ + height_ * height_) / 12.0f * mass_ratio;
    }
  }

  float SteelTarget::calculateMomentumTransferRatio(float angle_to_normal) const
  {
    // Simple model: perpendicular hits (0°) transfer maximum momentum
    // Oblique hits transfer less based on cos(angle)
    // At grazing angles (90°), very little momentum is transferred
    float cos_angle = std::cos(angle_to_normal);

    // Use squared cosine for more realistic falloff
    // Full transfer at 0°, ~0.5 at 45°, ~0 at 90°
    float transfer = cos_angle * cos_angle;

    // Clamp to reasonable range [0.1, 1.0] (even grazing hits transfer some momentum)
    return std::max(0.1f, transfer);
  }

  void SteelTarget::applyImpulse(const btk::math::Vector3D& impulse, const btk::math::Vector3D& world_position)
  {
    // Linear impulse
    velocity_ms_ += impulse / mass_kg_;

    // Angular impulse: apply torque consistently with local-space inertia tensor.
    // 1) Lever arm and force in world space
    btk::math::Vector3D r_world = world_position - position_;
    btk::math::Vector3D F_world = impulse;

    // 2) Convert r and F to local space using the conjugate (inverse) rotation
    btk::math::Quaternion inv_orientation = orientation_.conjugate();
    btk::math::Vector3D r_local = inv_orientation.rotate(r_world);
    btk::math::Vector3D F_local = inv_orientation.rotate(F_world);

    // 3) Torque in local space
    btk::math::Vector3D torque_local = r_local.cross(F_local);

    // 4) Angular acceleration in local space using diagonal inertia tensor
    btk::math::Vector3D ang_acc_local(torque_local.x / inertia_tensor_.x, torque_local.y / inertia_tensor_.y, torque_local.z / inertia_tensor_.z);

    // 5) Convert angular acceleration back to world space and accumulate
    btk::math::Vector3D ang_acc_world = orientation_.rotate(ang_acc_local);
    angular_velocity_ += ang_acc_world;
  }

  void SteelTarget::applyForce(const btk::math::Vector3D& force, const btk::math::Vector3D& world_position, float dt)
  {
    // Convert force to impulse
    btk::math::Vector3D impulse = force * dt;
    applyImpulse(impulse, world_position);
  }

  void SteelTarget::timeStep(float dt)
  {
    // Clamp dt to maximum 1 second
    dt = std::min(dt, 1.0f);

    // Subdivide into smaller steps if needed for stability
    constexpr float MAX_SUBSTEP_DT = 0.001f; // 1ms maximum substep

    // Subdivide into smaller steps if needed
    int num_substeps = static_cast<int>(std::ceil(dt / MAX_SUBSTEP_DT));
    float substep_dt = dt / num_substeps;

    for(int i = 0; i < num_substeps; ++i)
    {
      // Apply gravity (BTK: Y is up, so gravity is in -Y direction)
      btk::math::Vector3D gravity_force(0.0f, -btk::physics::Constants::GRAVITY * mass_kg_, 0.0f);
      applyForce(gravity_force, position_, substep_dt);

      // Apply chain tension forces
      applyChainForces(substep_dt);

      // Apply damping proportional to dt
      // Convert damping coefficients to per-second rates
      // damping_factor = damping_coefficient^dt
      float linear_damping_factor = std::pow(LINEAR_DAMPING, substep_dt);
      float angular_damping_factor = std::pow(ANGULAR_DAMPING, substep_dt);
      velocity_ms_ = velocity_ms_ * linear_damping_factor;
      angular_velocity_ = angular_velocity_ * angular_damping_factor;

      // Semi-implicit Euler integration
      position_ += velocity_ms_ * substep_dt;

      // Angular velocity integration
      float angular_speed = angular_velocity_.magnitude();
      if(angular_speed > 1e-6f)
      {
        float angle = angular_speed * substep_dt;
        btk::math::Vector3D axis = angular_velocity_ / angular_speed;
        btk::math::Quaternion rotation = btk::math::Quaternion::fromAxisAngle(axis, angle);
        orientation_ = rotation * orientation_;
        orientation_.normalize();
        // Recompute surface normal from orientation.
        // Local default normal is (0, 0, -1) (uprange), so rotate that into world space.
        normal_ = orientation_.rotate(btk::math::Vector3D(0.0f, 0.0f, -1.0f));
      }
    }

    // Update is_moving flag based on velocity thresholds with time-window settle detection
    float linear_speed = velocity_ms_.magnitude();
    float angular_speed = angular_velocity_.magnitude();

    if(linear_speed < VELOCITY_THRESHOLD && angular_speed < ANGULAR_VELOCITY_THRESHOLD)
    {
      // Accumulate time spent below thresholds
      time_below_threshold_s_ += dt;

      // Only settle after sustained period below threshold (avoids settling at swing apex)
      if(time_below_threshold_s_ >= SETTLE_TIME_THRESHOLD_S)
      {
        is_moving_ = false;
      }
    }
    else
    {
      // Reset settle timer when speeds exceed thresholds
      time_below_threshold_s_ = 0.0f;
      is_moving_ = true;
    }
  }

  bool SteelTarget::applyWrappedChains(float dt)
  {
    using btk::math::Vector3D;
    if(anchors_.size() != 2)
      return false;
    const Vector3D bottom[2] = {localToWorld(anchors_[0].local_attachment_), localToWorld(anchors_[1].local_attachment_)};
    const Vector3D across_top = anchors_[1].world_fixed_ - anchors_[0].world_fixed_;
    const Vector3D across = bottom[1] - bottom[0];

    // Follow the turn from step to step so whole turns are counted
    constexpr float PI_F = 3.14159265f;
    if(std::hypot(across.x, across.z) > 0.2f * across.magnitude())
    {
      const float now = std::atan2(-across.z, across.x) - std::atan2(-across_top.z, across_top.x);
      twist_ += std::remainder(now - twist_, 2.0f * PI_F);
    }

    const float rho = CHAIN_TOUCH_RADIUS;
    const float half_top = 0.5f * across_top.magnitude(), half_bottom = 0.5f * across.magnitude();
    if(half_top <= rho || half_bottom <= rho)
      return false;
    const float touch = std::acos(rho / half_top) + std::acos(rho / half_bottom);
    if(std::fabs(twist_) <= touch)
      return false;

    // Past that the chains run in to a column of radius rho, wind round it, and run out again.
    // Unrolled, each is a straight line with this much sideways travel over the height.
    const Vector3D middle = (bottom[0] + bottom[1]) * 0.5f;
    const Vector3D axis = (anchors_[0].world_fixed_ + anchors_[1].world_fixed_) * 0.5f - middle;
    const float height = axis.magnitude();
    if(height < 1e-4f)
      return false;
    const Vector3D up = axis / height;
    const float way = twist_ > 0.0f ? 1.0f : -1.0f;
    const float travel = std::sqrt(half_top * half_top - rho * rho) + std::sqrt(half_bottom * half_bottom - rho * rho) + rho * (std::fabs(twist_) - touch);
    const float length = std::sqrt(height * height + travel * travel);
    const float rest = 0.5f * (anchors_[0].rest_length_ + anchors_[1].rest_length_);

    float spin = angular_velocity_.dot(up);
    if(travel > 0.94f * rest)
    {
      // All the chain is used up going round: it binds and the plate can turn no further
      if(spin * way > 0.0f)
      {
        angular_velocity_ += up * (-1.15f * spin);
        spin = angular_velocity_.dot(up);
      }
      // A plate that tumbled end over end was not winding, so do not count that as a turn
      if(travel > 1.06f * rest)
        twist_ -= way * 2.0f * PI_F;
    }
    const Vector3D middle_velocity = velocity_ms_ + angular_velocity_.cross(middle - position_);
    const float growth = (-height * middle_velocity.dot(up) + travel * way * rho * spin) / length;
    if(length <= rest)
      return true; // slack, but still wound: nothing pulls
    const float tension = std::max(0.0f, SPRING_CONSTANT * (length - rest) + CHAIN_DAMPING * growth);

    for(const Vector3D& at : bottom)
    {
      Vector3D out = at - middle;
      out = out - up * out.dot(up);
      const float r = out.magnitude();
      if(r < 1e-5f)
        continue;
      out = out / r;
      const Vector3D around = up.cross(out);
      const float s = std::min(1.0f, rho / r);
      const Vector3D inward = out * -std::sqrt(1.0f - s * s) - around * (way * s);
      applyForce((up * height + inward * travel) * (tension / length), at, dt);
    }

    // Links dragging over each other, as a pure turning force about the column
    const Vector3D drag = up * (-2.0f * tension * CHAIN_FRICTION * rho * std::tanh(spin / 0.3f) * dt);
    const Vector3D local = orientation_.conjugate().rotate(drag);
    angular_velocity_ += orientation_.rotate(Vector3D(local.x / inertia_tensor_.x, local.y / inertia_tensor_.y, local.z / inertia_tensor_.z));
    return true;
  }

  void SteelTarget::applyChainForces(float dt)
  {
    if(applyWrappedChains(dt))
      return;
    for(const auto& anchor : anchors_)
    {
      // Transform local attachment to world space
      btk::math::Vector3D world_attachment = localToWorld(anchor.local_attachment_);

      // Vector from world_fixed to world_attachment
      btk::math::Vector3D vec = world_attachment - anchor.world_fixed_;
      float distance = vec.magnitude();

      if(distance < 1e-6f)
        continue; // Avoid division by zero

      // Chain tension: only applies force when stretched beyond rest length
      float extension = distance - anchor.rest_length_;

      // Chains can't push, only pull (tension only when extended)
      if(extension > 0.0f)
      {
        // Direction from attachment to fixed (pulling back)
        btk::math::Vector3D direction = (anchor.world_fixed_ - world_attachment) / distance;

        // Calculate velocity of attachment point along chain direction
        // Velocity of a point on rigid body = v_com + omega × r
        btk::math::Vector3D r = world_attachment - position_;
        btk::math::Vector3D attachment_velocity = velocity_ms_ + angular_velocity_.cross(r);

        // Direction points toward the anchor, so positive velocity is shortening.
        float velocity_along_chain = attachment_velocity.dot(direction);

        // Damping increases tension during extension and reduces it during
        // shortening. Clamp the combined force: a chain can pull but never push.
        float tension = std::max(0.0f, SPRING_CONSTANT * extension - CHAIN_DAMPING * velocity_along_chain);
        btk::math::Vector3D total_force = direction * tension;

        // Apply force at world_attachment point (handles both linear and angular)
        applyForce(total_force, world_attachment, dt);
      }
    }
  }

  void SteelTarget::recordImpact(const btk::ballistics::Bullet& bullet)
  {
    // Convert bullet position and velocity to target-local coordinates
    btk::math::Vector3D local_pos = bullet.getPosition() - position_;
    btk::math::Quaternion inv_orientation = orientation_.conjugate();
    btk::math::Vector3D local_pos_rotated = inv_orientation.rotate(local_pos);
    btk::math::Vector3D local_vel_rotated = inv_orientation.rotate(bullet.getVelocity());

    // Clamp local position to actual target bounds (for line break rule hits)
    // This ensures texture mapping works correctly even when hit point is outside bounds
    float half_width = width_ * 0.5f;
    float half_height = height_ * 0.5f;
    btk::math::Vector3D local_pos_clamped = local_pos_rotated;

    if(is_oval_)
    {
      // For oval targets, clamp to ellipse boundary
      float nx = local_pos_rotated.x / half_width;
      float ny = local_pos_rotated.y / half_height;
      float dist_from_center = std::sqrt(nx * nx + ny * ny);
      if(dist_from_center > 1.0f)
      {
        // Project point onto ellipse boundary by scaling normalized coordinates
        float scale = 1.0f / dist_from_center;
        local_pos_clamped.x = nx * scale * half_width;
        local_pos_clamped.y = ny * scale * half_height;
      }
    }
    else
    {
      // For rectangular targets, clamp to rectangle boundary
      local_pos_clamped.x = std::max(-half_width, std::min(half_width, local_pos_rotated.x));
      local_pos_clamped.y = std::max(-half_height, std::min(half_height, local_pos_rotated.y));
    }
    // Z component stays the same (should be near 0 anyway)

    // Determine which face was hit based on bullet velocity vs surface normal.
    // If the bullet velocity opposes the surface normal (dot < 0), it struck the front face.
    // If it roughly aligns with the normal (dot > 0), it struck the back face.
    btk::math::Vector3D vel_world = bullet.getVelocity();
    bool is_front_face = vel_world.dot(normal_) < 0.0f;

    // Store impact in local coordinates (use original position for physics, clamped for display)
    impacts_.emplace_back(local_pos_rotated, local_vel_rotated, bullet.getDiameter(), 0.0f);

    // Draw impact using clamped position to ensure it's within texture bounds
    drawImpactOnTexture(local_pos_clamped, bullet.getDiameter(), vel_world.magnitude(), is_front_face);
  }

#ifdef __EMSCRIPTEN__
  emscripten::val SteelTarget::getTexture() const
  {
    using namespace emscripten;
    if(texture_buffer_.empty())
    {
      return val::global("Uint8Array").new_(0);
    }
    return val(typed_memory_view(texture_buffer_.size(), texture_buffer_.data()));
  }
#endif

  void SteelTarget::setColors(uint8_t paint_r, uint8_t paint_g, uint8_t paint_b, uint8_t metal_r, uint8_t metal_g, uint8_t metal_b)
  {
    paint_color_[0] = paint_r;
    paint_color_[1] = paint_g;
    paint_color_[2] = paint_b;
    metal_color_[0] = metal_r;
    metal_color_[1] = metal_g;
    metal_color_[2] = metal_b;
  }

  void SteelTarget::initializeTexture()
  {
    // texture_width_ and texture_height_ set by constructor
    size_t pixel_count = texture_width_ * texture_height_;
    texture_buffer_.resize(pixel_count * 4);

    // Fill entire texture with paint color (fully opaque): one pixel, then keep doubling it
    const uint8_t pixel[4] = {paint_color_[0], paint_color_[1], paint_color_[2], 255};
    std::memcpy(texture_buffer_.data(), pixel, 4);
    for(size_t filled = 4; filled < texture_buffer_.size(); filled *= 2)
    {
      std::memcpy(texture_buffer_.data() + filled, texture_buffer_.data(), std::min(filled, texture_buffer_.size() - filled));
    }
  }

  void SteelTarget::drawImpactOnTexture(const btk::math::Vector3D& local_position, float bullet_diameter, float speed, bool is_front_face)
  {
    // In local frame, target is in XY plane (Z is normal)
    // Map X and Y to UV coordinates [0, 1]
    float u = 0.5f + local_position.x / width_;
    float v = 0.5f + local_position.y / height_;

    // Skip if outside texture bounds
    if(u < 0.0f || u > 1.0f || v < 0.0f || v > 1.0f)
    {
      return;
    }

    // Texture is split: left half = front face (u=0-0.5), right half = back face (u=0.5-1.0)
    const int face_width = texture_width_ / 2;
    const int u_offset = is_front_face ? 0 : face_width;
    const float center_x = u * face_width;
    const float center_y = v * texture_height_;
    const float pixel_x = width_ / face_width;       // m
    const float pixel_y = height_ / texture_height_; // m
    const float pixel = std::max(pixel_x, pixel_y);  // m
    const float soft = std::max(pixel, 0.0006f);     // m, half width of the blend at an edge

    auto smooth = [](float from, float to, float x)
    {
      float t = std::max(0.0f, std::min(1.0f, (x - from) / (to - from)));
      return t * t * (3.0f - 2.0f * t);
    };

    // Direction from the center, 0 to 1 around the circle. Within 0.0007 of the true angle and much
    // cheaper, which counts here: a hit covers every pixel of a small plate.
    auto direction = [](float y, float x)
    {
      const float ax = std::abs(x), ay = std::abs(y);
      const float a = std::min(ax, ay) / std::max(std::max(ax, ay), 1e-9f);
      float turn = a * (0.125f + 0.0435f * (1.0f - a)); // First eighth
      turn = ay > ax ? 0.25f - turn : turn;
      turn = x < 0.0f ? 0.5f - turn : turn;
      return y < 0.0f ? 1.0f - turn : turn;
    };

    // A fast bullet knocks more paint off than a slow one (m)
    const float chip = std::max(bullet_diameter * (1.5f + 1.3f * std::min(speed / 850.0f, 1.0f)), 2.0f * pixel);

    // Ragged edge of the bare patch and brightness of its streaks, by direction from the center
    constexpr int DIRECTIONS = 256;
    float edge[DIRECTIONS];
    float streak[DIRECTIONS];
    constexpr int WAVES[] = {2, 3, 5, 9, 14, 23};
    constexpr float WAVE_SIZES[] = {0.07f, 0.07f, 0.07f, 0.07f, 0.06f, 0.05f};
    float phases[6];
    for(float& phase : phases)
    {
      phase = btk::math::Random::uniform(0.0f, 2.0f * M_PI_F);
    }
    for(int i = 0; i < DIRECTIONS; ++i)
    {
      float ragged = 1.0f;
      for(int k = 0; k < 6; ++k)
      {
        ragged += WAVE_SIZES[k] * std::sin(WAVES[k] * 2.0f * M_PI_F * i / DIRECTIONS + phases[k]);
      }
      edge[i] = chip * ragged;
      streak[i] = btk::math::Random::uniform(-1.0f, 1.0f);
    }

    // Bullet fragments scratch the paint outward, at most one to a sector
    constexpr int SECTORS = 36;
    struct Fleck
    {
      float angle, start, end, half_width; // rad from the middle of the sector, then m
    };
    Fleck flecks[SECTORS];
    float reach = chip * 1.7f; // m, farthest pixel that can change
    for(Fleck& fleck : flecks)
    {
      bool loose = btk::math::Random::uniform(0.0f, 1.0f) < 0.4f; // Landed away from the patch
      fleck.angle = btk::math::Random::uniform(-0.05f, 0.05f);
      fleck.start = loose ? chip * btk::math::Random::uniform(1.2f, 2.0f) : 0.0f;
      fleck.end = loose ? fleck.start + chip * btk::math::Random::uniform(0.1f, 0.4f) : chip * btk::math::Random::uniform(1.0f, 2.1f);
      fleck.half_width = bullet_diameter * btk::math::Random::uniform(0.03f, 0.11f);
      reach = std::max(reach, fleck.end);
    }

    const int x_from = std::max(0, static_cast<int>(center_x - reach / pixel_x));
    const int x_to = std::min(face_width - 1, static_cast<int>(center_x + reach / pixel_x) + 1);
    const int y_from = std::max(0, static_cast<int>(center_y - reach / pixel_y));
    const int y_to = std::min(texture_height_ - 1, static_cast<int>(center_y + reach / pixel_y) + 1);

    for(int py = y_from; py <= y_to; ++py)
    {
      for(int px = x_from; px <= x_to; ++px)
      {
        const float dx = (px + 0.5f - center_x) * pixel_x;
        const float dy = (py + 0.5f - center_y) * pixel_y;
        const float r = std::sqrt(dx * dx + dy * dy);
        if(r > reach)
          continue;

        const float turn = direction(dy, dx);
        const float at = turn * DIRECTIONS;
        const int i = static_cast<int>(at) % DIRECTIONS;
        const float between = at - std::floor(at);
        const float edge_here = edge[i] + (edge[(i + 1) % DIRECTIONS] - edge[i]) * between;
        const float streak_here = streak[i] + (streak[(i + 1) % DIRECTIONS] - streak[i]) * between;

        // How much paint is gone here
        float bare = 1.0f - smooth(edge_here - soft, edge_here + soft, r);
        const float sector = turn * SECTORS;
        const Fleck& fleck = flecks[static_cast<int>(sector) % SECTORS];
        if(r > fleck.start && r < fleck.end)
        {
          const float off = (sector - std::floor(sector) - 0.5f) * 2.0f * M_PI_F / SECTORS;
          const float side = std::abs(off - fleck.angle) * r;
          const float taper = fleck.half_width * std::sqrt(1.0f - (r - fleck.start) / (fleck.end - fleck.start));
          bare = std::max(bare, std::max(0.0f, std::min(1.0f, (taper - side) / pixel + 0.5f)) * std::min(1.0f, 2.0f * taper / pixel));
        }

        // Bright scoured steel around the lead that splashed in the middle
        const float lead = 1.0f - smooth(0.25f * chip, 0.85f * chip, r * (1.0f + 0.25f * streak_here));
        const float tone = (1.30f + 0.16f * streak_here) * (1.0f - lead) + (0.62f + 0.10f * streak_here) * lead;
        const float soot = 0.45f * (1.0f - smooth(0.9f * chip, 1.6f * chip, r));

        uint8_t* texel = &texture_buffer_[(static_cast<size_t>(py) * texture_width_ + u_offset + px) * 4];
        for(int c = 0; c < 3; ++c)
        {
          const float around = texel[c] * (1.0f - soot * (1.0f - bare));
          texel[c] = static_cast<uint8_t>(std::min(255.0f, around + (metal_color_[c] * tone - around) * bare));
        }

        // Alpha holds the height of the surface: 255 is fresh paint, then bare steel, then the dish the bullet left
        const float dish = 1.0f - smooth(0.0f, 0.75f * chip, r);
        const float height = 255.0f - 45.0f * bare - 150.0f * dish;
        texel[3] = static_cast<uint8_t>(std::min(static_cast<float>(texel[3]), std::max(0.0f, height)));
      }
    }
  }

} // namespace btk::rendering
